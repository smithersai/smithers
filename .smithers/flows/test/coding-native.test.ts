import { NodeCrypto, NodeServices } from "@effect/platform-node"
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Effect, Layer, ManagedRuntime, Redacted, Schema } from "effect"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import {
  NativeCoding,
  NativeCodingError,
  nativeLayer,
  NativeTransport,
  type Operation,
  requestIdFor,
  StackCandidate
} from "../coding/native.ts"
import { plannableHistory } from "../coding/planning.ts"
import { CodingError, type Plan } from "../coding/schema.ts"
import { Candidate, stackBaseLayer } from "../coding/stack.ts"

test("native invocation UUIDs remain stable across retry and differ between durable actions", () => {
  const first = requestIdFor("execution-1", "create/database")
  assert.match(first, /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.equal(requestIdFor("execution-1", "create/database"), first)
  assert.notEqual(requestIdFor("execution-1", "create/server"), first)
  assert.notEqual(requestIdFor("execution-2", "create/database"), first)
})

const helper = process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY
test("native file patches cannot bypass the unavailable atomic provider", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "coding-native-file-gate-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = join(root, "a.txt")
  await writeFile(target, "original\n")
  const sentinel = join(root, "helper")
  // A real subprocess would leave this marker if the policy dispatched it.
  await writeFile(sentinel, "#!/bin/sh\nprintf ran > dispatched\nexit 1\n", { mode: 0o700 })
  const layer = nativeLayer({ repositoryPath: root, helperPath: sentinel }).pipe(Layer.provide(NodeServices.layer))
  const operationId = "a".repeat(128)
  const operation: Operation = {
    operation: "apply_files",
    requestId: requestIdFor("unqualified", "patch"),
    expectedOperationId: operationId,
    target: {
      changeId: "z".repeat(32),
      commitId: "b".repeat(40),
      treeId: "c".repeat(40),
      operationId,
      parentCommitIds: ["d".repeat(40)]
    },
    files: [{ path: "a.txt", beforeDigest: "e".repeat(64), content: "replacement\n" }]
  }
  const failure = await Effect.runPromise(
    Effect.flatMap(NativeCoding, (native) => Effect.flip(native.apply(operation))).pipe(Effect.provide(layer))
  )
  assert.equal(await readFile(target, "utf8"), "original\n")
  assert.deepEqual((await readdir(root)).sort(), ["a.txt", "helper"])
  assert.equal(failure.code, "host_unavailable")
  assert.match(failure.message, /atomic file mutation provider unavailable/i)
})

test("packaged helper accepts a native change and replays its JJ receipt", {
  skip: helper === undefined ? "Build the workspace helper and set SMITHERS_WORKSPACE_JJ_EXPORT_BINARY" : false,
  timeout: 120_000
}, async (t) => {
  assert.ok(helper)
  const temporary = await mkdtemp(join(tmpdir(), "coding-native-helper-"))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const repo = join(temporary, "repo")
  execFileSync("jj", ["git", "init", repo], { stdio: "pipe" })
  const layer = nativeLayer({ repositoryPath: repo, helperPath: helper, sourcePublication: "local-only" }).pipe(
    Layer.provide(NodeServices.layer)
  )
  const run = <A, E>(f: (native: NativeCoding["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.flatMap(NativeCoding, f).pipe(Effect.provide(layer)))
  const before = await run((native) => native.read())
  assert.equal(before.head.kind, "resolved")
  if (before.head.kind !== "resolved") return
  const request: Operation = {
    operation: "create",
    requestId: requestIdFor("acceptance", "first"),
    expectedOperationId: before.operationId,
    target: before.head,
    description: "first change"
  }
  const accepted = await run((native) => native.apply(request))
  assert.equal(accepted.status, "accepted")
  if (accepted.status !== "accepted") return
  assert.equal(accepted.parentOperationId, before.operationId)
  assert.equal(accepted.revision.description?.trim(), "first change")
  const replay = await run((native) => native.apply(request))
  assert.equal(replay.status, "accepted")
  if (replay.status === "accepted") {
    assert.equal(replay.replayed, true)
    assert.equal(replay.operationId, accepted.operationId)
  }
  const duplicate = await run((native) => Effect.result(native.apply({ ...request, description: "changed" })))
  assert.equal(duplicate._tag, "Failure")
  if (duplicate._tag === "Failure") assert.equal(duplicate.failure.code, "request_conflict")
})

// These are transport conformance fixtures, not microVM acceptance receipts.
const candidate = { generation: 3, base: "a".repeat(40), head: "b".repeat(40) }
const proposal = { generation: 3, head: "c".repeat(40) }
const requestId = requestIdFor("stack-native", "capture")

const fixture = async (t: TestContext, receipt: unknown) => {
  const root = await mkdtemp(join(tmpdir(), "coding-stack-native-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const helper = join(root, "helper")
  await writeFile(helper, `#!/bin/sh\ncat > request.json\nprintf '%s' '${JSON.stringify(receipt)}'\n`, { mode: 0o700 })
  const layer = (transport: boolean, local = false) =>
    nativeLayer({
      repositoryPath: root,
      helperPath: helper,
      sourcePublication: local ? "local-only" : "cloud"
    }).pipe(Layer.provide(
      transport
        ? Layer.mergeAll(NodeServices.layer, NativeTransport.layerFrom(NodeServices.layer))
        : NodeServices.layer
    ))
  const run = <A, E>(
    transport: boolean,
    call: (native: NativeCoding["Service"]) => Effect.Effect<A, E>,
    local = false
  ) => Effect.runPromise(Effect.flatMap(NativeCoding, call).pipe(Effect.provide(layer(transport, local))))
  return { root, run }
}

test("reserved native providers refuse absent installed transport and draft publication before any subprocess", async (t) => {
  const { root, run } = await fixture(t, candidate)
  for (const [transport, local] of [[false, false], [true, true]] as const) {
    for (
      const operation of [
        (native: NativeCoding["Service"]) => native.stackCandidate!(requestId),
        (native: NativeCoding["Service"]) => native.stackPropose!(requestId, 3)
      ]
    ) {
      const error = await run(transport, (native) => Effect.flip(operation(native)), local)
      assert.equal(error.code, "source_refused")
      assert.match(error.message, /source_refused: native_stack_authority_missing/)
    }
  }
  assert.deepEqual(await readdir(root), ["helper"])
})

test("reserved native providers validate invocation identity and generation before dispatch", async (t) => {
  const { root, run } = await fixture(t, proposal)
  for (const invalid of ["", "../credential", "not-an-invocation"]) {
    const error = await run(true, (native) => Effect.flip(native.stackCandidate!(invalid)))
    assert.equal(error.code, "invalid_request")
  }
  for (const invalid of [0, -1, 1.5, NaN, Infinity]) {
    const error = await run(true, (native) => Effect.flip(native.stackPropose!(requestId, invalid)))
    assert.equal(error.code, "invalid_request")
  }
  assert.deepEqual(await readdir(root), ["helper"])
})

test("candidate provider sends only invocation identity and installed repository binding", async (t) => {
  const { root, run } = await fixture(t, candidate)
  assert.deepEqual(await run(true, (native) => native.stackCandidate!(requestId)), candidate)
  assert.deepEqual(JSON.parse(await readFile(join(root, "request.json"), "utf8")), {
    operation: "stack.candidate",
    requestId,
    repositoryPath: root
  })
})

test("proposal provider sends its exact generation and rejects another generation", async (t) => {
  const { root, run } = await fixture(t, proposal)
  assert.deepEqual(await run(true, (native) => native.stackPropose!(requestId, 3)), proposal)
  assert.deepEqual(JSON.parse(await readFile(join(root, "request.json"), "utf8")), {
    operation: "stack.propose",
    requestId,
    generation: 3,
    repositoryPath: root
  })
  const error = await run(true, (native) => Effect.flip(native.stackPropose!(requestId, 4)))
  assert.equal(error.code, "invalid_receipt")
})

for (
  const receipt of [
    { generation: 0, base: candidate.base, head: candidate.head },
    { ...candidate, head: "invalid" },
    null
  ]
) {
  test(`candidate provider refuses malformed native receipts: ${JSON.stringify(receipt)}`, async (t) => {
    const { run } = await fixture(t, receipt)
    const error = await run(true, (native) => Effect.flip(native.stackCandidate!(requestId)))
    assert.equal(error.code, "invalid_receipt")
  })
}

test("reserved native providers preserve typed native refusals", async (t) => {
  const { run } = await fixture(t, { error: { code: "source_refused", message: "Current run changed" } })
  const error = await run(true, (native) => Effect.flip(native.stackCandidate!(requestId)))
  assert.equal(error.code, "source_refused")
  assert.equal(error.message, "Current run changed")
})

const packagedHelper = process.env.SMITHERS_STACK_TEST_HELPER ?? helper
test("unprovisioned packaged reserved dispatch refuses through the Action boundary without touching the workspace", {
  skip: packagedHelper === undefined ? "Build smithers-jj-export and set SMITHERS_STACK_TEST_HELPER" : false
}, async (t) => {
  assert.ok(packagedHelper)
  const root = await mkdtemp(join(tmpdir(), "coding-stack-packaged-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const Capture = Flow.make("test/native-stack-capture", {
    payload: {},
    success: StackCandidate,
    error: Schema.Union([CodingError, NativeCodingError]),
    body: () => Candidate.call({})
  })
  const native = nativeLayer({ repositoryPath: root, helperPath: packagedHelper }).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NativeTransport.layerFrom(NodeServices.layer)))
  )
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(Interpreter.layer(Capture), stackBaseLayer.pipe(Layer.provide(native))).pipe(
      Layer.provideMerge(Action.layerImplementations),
      Layer.provideMerge(FlowEngine.layerMemory),
      Layer.provideMerge(NodeCrypto.layer)
    )
  )
  t.after(() => runtime.dispose())
  const error = await runtime.runPromise(
    Effect.flip(Capture.execute({}, { executionId: "unprovisioned-reserved-dispatch" }))
  )
  assert.ok(error instanceof NativeCodingError)
  assert.equal(error.code, "invalid_request")
  assert.equal(error.message, "Invalid provisioned source publication configuration or native identity")
  assert.deepEqual(await readdir(root), [])
})

test("private native credential reaches source import, publication and reserved transports", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "coding-native-private-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const helper = join(root, "helper")
  await writeFile(
    helper,
    `#!/bin/sh\ncat > request.json\nprintf '%s' "$SMITHERS_NATIVE_REPOSITORY_TOKEN" > credential.txt\nprintf '%s' '${
      JSON.stringify(candidate)
    }'\n`,
    { mode: 0o700 }
  )
  const layer = nativeLayer({
    repositoryPath: root,
    helperPath: helper,
    sourcePublication: "cloud",
    nativeRepositoryToken: Redacted.make("fixture-private-token")
  })
    .pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NativeTransport.layerFrom(NodeServices.layer))))
  const run = <A, E>(call: (native: NativeCoding["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.flatMap(NativeCoding, call).pipe(Effect.provide(layer)))
  await run((native) => native.stackCandidate!(requestId))
  assert.equal(await readFile(join(root, "credential.txt"), "utf8"), "fixture-private-token")
  assert.equal((await readFile(join(root, "request.json"), "utf8")).includes("fixture-private-token"), false)
  await run((native) =>
    Effect.result(native.importSource!({
      requestId,
      commits: [{
        commitId: "a".repeat(40),
        ref: `refs/smithers/workspaces/11111111-1111-4111-8111-111111111111/sources/${"a".repeat(40)}`
      }]
    }))
  )
  assert.equal(await readFile(join(root, "credential.txt"), "utf8"), "fixture-private-token")
  assert.equal(JSON.parse(await readFile(join(root, "request.json"), "utf8")).operation, "import_source")
  assert.equal((await readFile(join(root, "request.json"), "utf8")).includes("fixture-private-token"), false)
  await run((native) => Effect.result(native.read()))
  assert.equal(await readFile(join(root, "credential.txt"), "utf8"), "")
})

test("native import distinguishes malformed refs from duplicate identities before transport", async (t) => {
  const { root, run } = await fixture(t, {})
  const commit = {
    commitId: "a".repeat(40),
    ref: `refs/smithers/workspaces/11111111-1111-4111-8111-111111111111/sources/${"a".repeat(40)}`
  }
  for (
    const [commits, reason] of [
      [[{ ...commit, commitId: "short" }], "native_import_identity_invalid"],
      [[commit, commit], "native_import_duplicate_or_zero"]
    ] as const
  ) {
    const error = await run(true, (native) => Effect.flip(native.importSource!({ requestId, commits })))
    assert.equal(error.code, "source_refused")
    assert.ok(error.message.includes(`source_refused: ${reason}`))
  }
  assert.deepEqual(await readdir(root), ["helper"])
})

test("malformed import collections still return their named refusal", async (t) => {
  const { root, run } = await fixture(t, {})
  const commits = "not-an-array" as unknown as ReadonlyArray<{ commitId: string; ref: string }>
  const error = await run(true, (native) => Effect.flip(native.importSource!({ requestId, commits })))
  assert.equal(error.code, "source_refused")
  assert.match(error.message, /source_refused: native_import_identity_invalid/)
  assert.deepEqual(await readdir(root), ["helper"])
})

/** A helper that enforces the protocol's 100-ID bound and answers from a counter file. */
const pointReadHelper = async (t: TestContext, moveOperationAfter?: number) => {
  const root = await mkdtemp(join(tmpdir(), "coding-native-read-batches-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const helper = join(root, "helper")
  await writeFile(
    helper,
    `#!${process.execPath}
const fs = require("node:fs")
const request = JSON.parse(fs.readFileSync(0, "utf8"))
const calls = (fs.existsSync("calls") ? Number(fs.readFileSync("calls", "utf8")) : 0) + 1
fs.writeFileSync("calls", String(calls))
if (request.changeIds.length > 100) {
  console.log(JSON.stringify({ error: { code: "invalid_request", message: "read accepts at most 100 change IDs" } }))
  process.exit(1)
}
const moved = ${moveOperationAfter ?? "Infinity"}
const operationId = (calls > moved ? "b" : "a").repeat(128)
const revision = (changeId, hex) => ({
  kind: "resolved", changeId, operationId, commitId: hex.repeat(40), treeId: hex.repeat(40), parentCommitIds: []
})
console.log(JSON.stringify({
  status: "read",
  operationId,
  head: revision("k".repeat(32), "0"),
  revisions: request.changeIds.map((id) => revision(id, "1")),
  ...(request.historyLimit === undefined ? {} : { history: [], historyComplete: calls === 1 })
}))
`,
    { mode: 0o700 }
  )
  const layer = nativeLayer({ repositoryPath: root, helperPath: helper, sourcePublication: "local-only" }).pipe(
    Layer.provide(NodeServices.layer)
  )
  return { root, layer }
}
const changeIdsOf = (count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      "k".repeat(28) +
      [...index.toString(16).padStart(4, "0")].map((digit) => "klmnopqrstuvwxyz"[parseInt(digit, 16)]).join("")
  )

test("a native read of more change IDs than one helper request answers every one, in order", async (t) => {
  const { root, layer } = await pointReadHelper(t)
  const changeIds = changeIdsOf(493)
  const read = await Effect.runPromise(
    Effect.flatMap(NativeCoding, (native) => native.read(changeIds, 3)).pipe(Effect.provide(layer))
  )
  assert.deepEqual(read.revisions.map((revision) => revision.changeId), changeIds)
  assert.equal(read.historyComplete, true, "history comes from the first request only")
  assert.equal(await readFile(join(root, "calls"), "utf8"), "5")
})

test("a native read at the protocol bound takes one request", async (t) => {
  const { root, layer } = await pointReadHelper(t)
  const read = await Effect.runPromise(
    Effect.flatMap(NativeCoding, (native) => native.read(changeIdsOf(100))).pipe(Effect.provide(layer))
  )
  assert.equal(read.revisions.length, 100)
  assert.equal(await readFile(join(root, "calls"), "utf8"), "1")
})

test("a repository that moves during a long native read refuses the read as busy", async (t) => {
  const { layer } = await pointReadHelper(t, 2)
  const error = await Effect.runPromise(
    Effect.flip(Effect.flatMap(NativeCoding, (native) => native.read(changeIdsOf(250)))).pipe(Effect.provide(layer))
  )
  assert.ok(error instanceof NativeCodingError)
  assert.equal(error.code, "workspace_busy")
})

test("packaged helper reads a stack longer than one request", {
  skip: helper === undefined ? "Build the workspace helper and set SMITHERS_WORKSPACE_JJ_EXPORT_BINARY" : false,
  timeout: 120_000
}, async (t) => {
  assert.ok(helper)
  const repo = await mkdtemp(join(tmpdir(), "coding-native-long-read-"))
  t.after(() => rm(repo, { recursive: true, force: true }))
  const jj = (...args: Array<string>) =>
    execFileSync("jj", ["--no-pager", "--color=never", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, JJ_USER: "Smithers Test", JJ_EMAIL: "smithers@example.test", JJ_CONFIG: "/dev/null" }
    })
  jj("git", "init")
  for (let index = 0; index < 101; index++) jj("new", "-m", `c${index}`)
  const changeIds = jj("log", "--no-graph", "-r", "::@- ~ root()", "-T", "change_id ++ \"\\n\"").split("\n").filter(
    Boolean
  )
  assert.equal(changeIds.length, 101)
  const read = await Effect.runPromise(
    Effect.flatMap(NativeCoding, (native) => native.read(changeIds)).pipe(
      Effect.provide(
        nativeLayer({ repositoryPath: repo, helperPath: helper, sourcePublication: "local-only" }).pipe(
          Layer.provide(NodeServices.layer)
        )
      )
    )
  )
  assert.deepEqual(read.revisions.map((revision) => revision.changeId), changeIds)
})

test("packaged helper reads a real merge, and planning keeps the line above it", {
  skip: helper === undefined ? "Build the workspace helper and set SMITHERS_WORKSPACE_JJ_EXPORT_BINARY" : false,
  timeout: 120_000
}, async (t) => {
  assert.ok(helper)
  const temporary = await mkdtemp(join(tmpdir(), "coding-native-merge-"))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const repo = join(temporary, "repo")
  execFileSync("jj", ["git", "init", repo], { stdio: "pipe" })
  const jj = (...args: Array<string>) => execFileSync("jj", args, { cwd: repo, stdio: "pipe" }).toString().trim()
  const change = (revset: string) => jj("log", "--no-graph", "-r", revset, "-T", "change_id")
  const commit = async (name: string) => {
    await writeFile(join(repo, `${name}.txt`), name)
    jj("commit", "-m", name)
    return change("@-")
  }
  const base = await commit("base")
  jj("new", base)
  const side = await commit("side")
  jj("new", base)
  const main = await commit("main")
  jj("new", main, side, "-m", "merge")
  const merge = change("@")
  jj("new")
  const after = await commit("after")
  const read = await Effect.runPromise(
    Effect.flatMap(NativeCoding, (native) => native.read([], 20)).pipe(
      Effect.provide(
        nativeLayer({ repositoryPath: repo, helperPath: helper, sourcePublication: "local-only" }).pipe(
          Layer.provide(NodeServices.layer)
        )
      )
    )
  )
  const history = read.history ?? []
  assert.ok([base, side, main].every((id) => history.some((row) => row.changeId === id)), "both lines are read")
  assert.deepEqual(plannableHistory(history).map((row) => row.changeId), [merge, after, change("@")])
})

test("a stack candidate carries a plan larger than one identity request, up to the helper's own limit", async (t) => {
  // Every atom repeats the request, so one long request passes 64 KiB with a single atom.
  const planOf = (prompt: string): Plan => {
    const source = {
      changeId: "k".repeat(32),
      commitId: "a".repeat(40),
      treeId: "b".repeat(40),
      operationId: "0".repeat(128),
      parentCommitIds: ["c".repeat(40)]
    }
    return {
      prompt,
      memoryRevision: "fixture",
      base: source,
      observedHead: source,
      changes: [{
        id: "fix",
        title: "Fix",
        intent: prompt,
        implementation: "coding/implementation",
        implementationDigest: "0".repeat(64),
        atoms: [{ changeId: null, message: "🐛 fix: it", intent: prompt, reads: [], writes: ["a.ts"] }],
        checks: []
      }]
    }
  }
  const { root, run } = await fixture(t, candidate)
  const plan = planOf("x".repeat(32_000))
  assert.ok(JSON.stringify(plan).length > 64 * 1024)
  assert.deepEqual(await run(true, (native) => native.stackCandidate!(requestId, plan)), candidate)
  const sent = JSON.parse(await readFile(join(root, "request.json"), "utf8"))
  assert.deepEqual(sent.plan, plan, "the helper receives the whole plan")

  await rm(join(root, "request.json"))
  const refused = await run(
    true,
    (native) => Effect.flip(native.stackCandidate!(requestId, planOf("x".repeat(1_100_000))))
  )
  assert.equal(refused.code, "invalid_request")
  assert.deepEqual(await readdir(root), ["helper"], "a request over the helper's limit starts no process")
})

test("a host without a usable helper says so, and never claims a lost receipt", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "coding-native-missing-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const saved = process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY
  t.after(() => {
    if (saved === undefined) delete process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY
    else process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY = saved
  })
  delete process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY
  const read = (helperPath?: string) =>
    Effect.runPromise(
      Effect.flatMap(NativeCoding, (native) => Effect.flip(native.read())).pipe(
        Effect.provide(
          nativeLayer({ repositoryPath: root, ...(helperPath === undefined ? {} : { helperPath }) }).pipe(
            Layer.provide(NodeServices.layer)
          )
        )
      )
    )
  const absent = join(root, "no-such-helper")
  const missing = await read(absent)
  assert.equal(missing.code, "host_unavailable")
  assert.ok(missing.message.includes(`${absent} was not found`), missing.message)
  const unset = await read()
  assert.equal(unset.code, "host_unavailable")
  assert.match(unset.message, /SMITHERS_WORKSPACE_JJ_EXPORT_BINARY|helper/i)
  assert.doesNotMatch(unset.message, /retry the same request/)
})
