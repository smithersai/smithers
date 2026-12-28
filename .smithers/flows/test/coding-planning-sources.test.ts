import { NodeCrypto as NativeCrypto } from "@effect/platform-node"
import { NodeServices } from "@effect/platform-node"
import { Action, Flow } from "@smthrs/flow"
import * as Evaluator from "@smthrs/model/Evaluator"
import * as Discovery from "@smthrs/registry/Discovery"
import * as Executable from "@smthrs/registry/Executable"
import { Effect, Layer, Schema } from "effect"
import * as EffectLayer from "effect/Layer"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import * as MemoryStore from "../../../packages/smithers/agent/memory/src/MemoryStore.ts"
import * as TestMemory from "../../../packages/smithers/agent/memory/src/test/TestMemory.ts"
import * as Jj from "../../../packages/smithers/flows/jj/src/Jj.ts"
import { namespace as learningNamespace } from "../coding/learnings.ts"
import { NativeCoding } from "../coding/native.ts"
import { gather } from "../coding/planning-memory.ts"
import {
  collectSources,
  extractPaths,
  maxSourceBytes,
  maxSources,
  maxSourcesBytes,
  reader as sourceReader,
  readmePaths,
  staleSources
} from "../coding/planning-sources.ts"
import { PlanningContext, planningMemory, planningPrompt, ReviewRequest } from "../coding/planning.ts"
import { CodingError, type Revision } from "../coding/schema.ts"
import { operations as wikiOperations } from "../wiki/operations.ts"
import type { PageSpec } from "../wiki/schema.ts"

const run = <A>(effect: Effect.Effect<A, never, import("effect/FileSystem").FileSystem | import("effect/Path").Path>) =>
  Effect.runPromise(effect.pipe(Effect.provide(EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer))))

test("request paths are extracted from prose without swallowing URLs or abbreviations", () => {
  assert.deepEqual(
    extractPaths(
      "Add a Purpose section to the README.md. Preserve the existing title.",
      "See docs/specs/product.md and src/a/b.ts (e.g. the loader), i.e. not https://example.com/README.md or www.example.com/x.md.",
      "Mention README.md again, plus a trailing one: notes/plan.md."
    ),
    ["README.md", "docs/specs/product.md", "src/a/b.ts", "notes/plan.md"]
  )
  // Prose that merely contains a dot is not a repository path.
  assert.deepEqual(extractPaths("Use e.g. etc. i.e. vs. Mr. Node.js and next.js here."), [])
  // Private, runtime and escaping trees are never planning evidence.
  assert.deepEqual(
    extractPaths("Read .git/config, .jj/repo.toml, node_modules/x/index.js, ../secret.ts and /etc/passwd.ts"),
    []
  )
  assert.deepEqual(extractPaths("Look at `.smithers/flows/coding/planning.ts`, then [the spec](docs/design.md)."), [
    ".smithers/flows/coding/planning.ts",
    "docs/design.md"
  ])
})

test("attached sources are capped per file and in total, and absences are named", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-sources-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  await writeFile(join(root, "README.md"), "# Canary\n\nAn introduction.\n")
  await writeFile(join(root, "big.md"), "a".repeat(maxSourceBytes + 4096))
  await mkdir(join(root, "docs"))
  await writeFile(join(root, "docs/one.md"), "b".repeat(maxSourceBytes))
  await writeFile(join(root, "docs/two.md"), "c".repeat(maxSourceBytes))
  await writeFile(join(root, "docs/three.md"), "d".repeat(maxSourceBytes))
  await writeFile(join(root, "docs/four.md"), "e".repeat(maxSourceBytes))
  await writeFile(join(root, "docs/five.md"), "f".repeat(maxSourceBytes))
  await writeFile(join(root, "binary.md"), "text\0more\n")
  await symlink("/etc/hosts", join(root, "escape.md"))

  const reader = await run(sourceReader(root))
  assert.deepEqual(await run(readmePaths(reader)), ["README.md"])

  const readme = await run(
    collectSources(reader, ["README.md", "docs/absent.md", "docs/absent.md", "binary.md", "escape.md"])
  )
  assert.equal(readme.sources.length, 1)
  assert.equal(readme.sources[0]!.path, "README.md")
  assert.equal(readme.sources[0]!.text, "# Canary\n\nAn introduction.\n")
  assert.equal(readme.sources[0]!.truncated, false)
  assert.match(readme.sources[0]!.digest, /^[0-9a-f]{64}$/)
  // A path that exists but is not bounded readable text is neither evidence
  // nor a stated absence; only a path with no file is reported missing.
  assert.deepEqual(readme.missing, ["docs/absent.md"])

  const truncated = await run(collectSources(reader, ["big.md"]))
  assert.equal(truncated.sources[0]!.truncated, true)
  assert.equal(truncated.sources[0]!.text.length, maxSourceBytes)
  // The digest identifies the WHOLE file, so a later edit past the cap shows.
  assert.notEqual(truncated.sources[0]!.digest, truncated.sources[0]!.text)

  const budget = await run(
    collectSources(reader, ["docs/one.md", "docs/two.md", "docs/three.md", "docs/four.md", "docs/five.md"])
  )
  assert.equal(budget.sources.length, 5)
  assert.equal(budget.sources.reduce((total, source) => total + Buffer.byteLength(source.text), 0), maxSourcesBytes)
  assert.deepEqual(budget.sources.map((source) => source.truncated), [false, false, false, false, true])
  assert.equal(budget.sources[4]!.text, "")
  assert.ok(budget.sources.length <= maxSources)
})

test("verification re-reads attached text and the stated absences", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-stale-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  await writeFile(join(root, "README.md"), "# Canary\n")
  const reader = await run(sourceReader(root))
  const collected = await run(collectSources(reader, ["README.md", "docs/absent.md"]))
  assert.deepEqual(await run(staleSources(reader, collected)), [])
  await writeFile(join(root, "README.md"), "# Canary\n\n## Purpose\n")
  assert.deepEqual(await run(staleSources(reader, collected)), ["README.md"])
  await writeFile(join(root, "README.md"), "# Canary\n")
  await mkdir(join(root, "docs"))
  await writeFile(join(root, "docs/absent.md"), "it exists now\n")
  assert.deepEqual(await run(staleSources(reader, collected)), ["docs/absent.md"])
})

test("the review payload carries the README text the planner used to ask for", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-payload-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const body = "# canary-sandbox\n\nAn existing introduction.\n"
  await writeFile(join(root, "README.md"), body)
  const input = { prompt: "Add a Purpose section to the README.md", feedback: "" }
  const reader = await run(sourceReader(root))
  const collected = await run(
    collectSources(reader, [...extractPaths(input.prompt), ...(await run(readmePaths(reader)))])
  )
  const revision = {
    changeId: "native-1",
    commitId: "commit-1",
    treeId: "tree-1",
    operationId: "operation",
    parentCommitIds: []
  }
  const context = Schema.decodeUnknownSync(PlanningContext)({
    head: revision,
    history: [{ ...revision, description: "✨ feat: seed" }],
    memory: [],
    memoryRevision: "sha256:memory",
    implementation: "coding/atoms",
    implementationDigest: "sha256:implementation",
    checks: ["fast", "slow"].map((tier) => ({
      id: tier,
      target: `//:${tier}`,
      flow: `checks/${tier}`,
      flowDigest: `sha256:${tier}`,
      tier,
      required: true
    })),
    ...collected
  })
  assert.deepEqual(context.sources?.map((source) => source.path), ["README.md"])
  assert.deepEqual(context.missing, [])
  const payload = Schema.encodeUnknownSync(ReviewRequest.payloadSchema)({ input, context })
  const prompt = planningPrompt(payload)
  assert.ok(prompt.includes(JSON.stringify(body).slice(1, -1)))
  assert.ok(prompt.includes("README.md"))
  t.diagnostic("The planner is handed the current README instead of parking the run on a clarification.")
})

// `gather` over a real repository and catalog, with the native adapter and jj
// scripted: `memory` is what chooses the wiki pages and files planning reads.
const DelegateStep = Action.make("planning-test/delegate-step", {
  payload: Executable.Invocation,
  success: Schema.Json
})
const Delegate = Flow.make("planning-test/delegate", {
  payload: Executable.Invocation,
  success: Schema.Json,
  body: (input) => DelegateStep.call(input)
})
type Row = Pick<Revision, "changeId" | "commitId" | "treeId" | "operationId"> & {
  readonly kind: "resolved"
  readonly parentCommitIds: Array<string>
  readonly description?: string
}
/** What one test changes about the repository or the operator's planning policy. */
type Variation = {
  readonly history?: (head: Row) => Array<Row>
  readonly policy?: Partial<Parameters<typeof gather>[0]>
}
const gathering = async (root: string, snapshotFailure?: Jj.JjError, variation: Variation = {}) => {
  const write = (path: string, text: string) => writeFile(join(root, path), text)
  await write("RUNTIME.md", "# Runtime\n\nThe runtime starts once.\n")
  await write("runtime.ts", "export const start = () => 1\n")
  await write("DEPLOY.md", "# Deploy\n\nDeploys ship on Fridays.\n")
  await write("deploy.ts", "export const ship = () => 2\n")
  await write("needed.ts", "export const needed = 3\n")
  await write("other.ts", "export const other = 4\n")
  for (const name of ["implement/atoms", "checks/fast", "checks/slow"]) {
    await mkdir(join(root, ".smithers", "flows", name), { recursive: true })
    await write(
      join(".smithers", "flows", name, "flow.mdx"),
      "---\ndescription: Planning fixture.\nflows: [planning-test/delegate]\ncapabilities: []\n---\nRun.\n"
    )
  }
  const spec = (id: string, title: string): PageSpec => ({
    id,
    title,
    purpose: title,
    kind: "current",
    document: `${id.toUpperCase()}.md`,
    inputs: [`${id}.ts`],
    related: []
  })
  const specs = [spec("runtime", "Runtime"), spec("deploy", "Deploy")]
  const ops = wikiOperations({ root, output: join(root, "..", "unused") })
  const pages = await Effect.runPromise(
    Effect.forEach(specs, (page) =>
      Effect.map(Effect.orDie(ops.collect(page)), (collected) => ({
        id: page.id,
        title: page.title,
        kind: "current" as const,
        body: `${page.title} notes.`,
        inputDigest: collected.inputDigest
      }))).pipe(Effect.provide(EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer)))
  )
  const executables = await Effect.runPromise(
    Effect.gen(function*() {
      const discovery = yield* Discovery.Discovery
      const found = yield* discovery.scan({ source: "project", root: join(root, ".smithers", "flows"), naming: "path" })
      return yield* Effect.forEach(
        found.entries,
        (descriptor) => Executable.fromDescriptor(descriptor, { delegates: [Delegate] })
      )
    }).pipe(
      Effect.provide(
        Discovery.layer.pipe(Layer.provideMerge(EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer)))
      )
    )
  )
  const revision = {
    kind: "resolved" as const,
    changeId: "k".repeat(32),
    commitId: "a".repeat(40),
    treeId: "b".repeat(40),
    operationId: "0".repeat(128),
    parentCommitIds: []
  }
  const services = Layer.mergeAll(
    Layer.succeed(NativeCoding, {
      sourcePublication: "cloud",
      read: () =>
        Effect.succeed({
          status: "read" as const,
          operationId: revision.operationId,
          head: revision,
          revisions: [],
          history: variation.history?.(revision) ?? [revision]
        }),
      apply: () => Effect.die("planning memory never edits"),
      publishOriginalSource: () => Effect.die("planning memory never publishes")
    }),
    Jj.layerNoop({
      snapshot: () =>
        snapshotFailure === undefined
          ? Effect.succeed({ commitId: revision.commitId, changeId: revision.changeId })
          : Effect.fail(snapshotFailure)
    }),
    Layer.succeed(Executable.Catalog, { executables, refused: [] }),
    EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer)
  )
  const options = {
    repositoryPath: root,
    pages: specs,
    wikiCitations: true,
    wikiProvider: {
      authorize: () => Effect.void,
      select: () => Effect.succeed([{ slug: "runtime" }]),
      read: () =>
        Effect.succeed({
          pageID: "runtime-page",
          slug: "runtime",
          revision: 3,
          digest: "1211c318f20749371082cb318ccb7c6eb01b8946e50bc12a0e9da745c28c5d23",
          title: "Runtime",
          markdown: "Runtime notes.",
          generated: { id: "runtime", inputDigest: pages[0]!.inputDigest, sourceRevision: "main@abc" }
        })
    },
    implementation: "implement/atoms",
    checks: ["fast", "slow"].map((tier) => ({
      id: tier,
      target: `//:${tier}`,
      flow: `checks/${tier}`,
      tier: tier as "fast" | "slow",
      required: true
    })),
    ...variation.policy
  }
  const input = { prompt: "Make start idempotent", feedback: "", wiki: { sourceRevision: "main@abc", pages } }
  return (
    judge: Layer.Layer<never>,
    memory: Layer.Layer<MemoryStore.MemoryStore> = TestMemory.layer.pipe(Layer.orDie)
  ) =>
    Effect.runPromise(
      Effect.result(gather(options, input).pipe(Effect.provide(Layer.mergeAll(services, judge, memory))))
    )
}

test("gather combines shared-selector wiki revisions with the files Jev keeps", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-gather-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const gathered = await (await gathering(root))(
    // The shared selector keeps Runtime; Jev keeps the two files needed and
    // declines every directory and every other candidate.
    Evaluator.layerScripted((request) => {
      const items = (request.state as { readonly items?: ReadonlyArray<{ readonly id?: string }> }).items ?? []
      return Object.fromEntries(
        Object.keys(request.questions).map((id) => {
          const item = items[Number(id.split("_")[1])]
          const kept = id.startsWith("needed_") && ["runtime", "runtime.ts", "needed.ts"].includes(item?.id ?? "")
          return [id, { probability: kept ? 0.9 : 0.05 }]
        })
      )
    }) as Layer.Layer<never>
  )
  assert.equal(gathered._tag, "Success")
  const context = gathered._tag === "Success" ? gathered.success : undefined
  assert.deepEqual(context?.memory.map((note) => [note.id, note.sourceRevision, note.markdown]), [
    ["runtime", "main@abc", "Runtime notes."]
  ])
  assert.deepEqual(context?.wikiCitations, [{
    pageID: "runtime-page",
    slug: "runtime",
    revision: 3,
    digest: "1211c318f20749371082cb318ccb7c6eb01b8946e50bc12a0e9da745c28c5d23"
  }])
  assert.deepEqual(context?.sources?.map((source) => source.path).sort(), ["needed.ts", "runtime.ts"])
  assert.deepEqual(context?.checks.map((check) => check.flow), ["checks/fast", "checks/slow"])
})

test("gather fails unavailable when Jev cannot judge, never planning with the wiki and files dropped", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-gather-unjudged-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const attempt = await gathering(root)
  const down = Layer.succeed(Evaluator.Evaluator)(Evaluator.Evaluator.of({
    evaluate: () => Effect.fail(new Evaluator.EvaluatorError({ code: "unreachable", message: "gateway down" }))
  })) as Layer.Layer<never>
  for (const [judge, reason] of [[down, "(unreachable: "], [Layer.empty, "(unconfigured: "]] as const) {
    const gathered = await attempt(judge)
    assert.equal(gathered._tag, "Failure")
    const error = gathered._tag === "Failure" ? gathered.failure : undefined
    assert.ok(error instanceof CodingError)
    assert.equal(error.code, "unavailable")
    assert.ok(error.message.includes(reason), error.message)
  }
})

const keepNothing = Evaluator.layerScripted((request) =>
  Object.fromEntries(Object.keys(request.questions).map((id) => [id, { probability: 0.05 }]))
) as Layer.Layer<never>

/** The snapshot precedes every judgement, so this suite's refusals never reach it. */
const inertJudge = Evaluator.layerScripted(() => Effect.die("a refused snapshot never judges")) as Layer.Layer<never>

/*
 * A native snapshot the planner cannot take is the host's failure, not a moved
 * source. On a real composed Linux install the confined coding host had no
 * writable temporary directory, so the supervised snapshot helper answered
 * ENOENT; `gather` called that `stale_revision`, a factory fault, and the TODO
 * spent all three attempts and was recorded "Every plan failed" with nothing
 * naming the site. Only a conflict is a replan, and only a denied capability is
 * the person's refusal.
 */
test("a snapshot the host cannot take is its own fault, and names the site", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-gather-snapshot-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const cases = [
    ["unknown", "execution", "native_snapshot_unavailable"],
    ["not_installed", "execution", "native_snapshot_unavailable"],
    ["unsupported_version", "execution", "native_snapshot_unavailable"],
    // Negative: a real source conflict is still the plan's to redo.
    ["conflict", "stale_revision", "native_snapshot_conflict"],
    // Negative: a refused capability stays the person's refusal, never relaxed
    // into a host fault that a replan would quietly retry.
    ["snapshot_refused", "source_refused", "native_snapshot_refused"],
    ["invalid_ref", "source_refused", "native_snapshot_refused"]
  ] as const
  for (const [code, expected, site] of cases) {
    const attempt = await gathering(
      root,
      new Jj.JjError({ code, message: "ENOENT: no such file or directory, mkdtemp" })
    )
    const gathered = await attempt(inertJudge)
    assert.equal(gathered._tag, "Failure", code)
    const error = gathered._tag === "Failure" ? gathered.failure : undefined
    assert.ok(error instanceof CodingError, code)
    assert.equal(error.code, expected, code)
    assert.ok(error.message.startsWith(`${site}: `), error.message)
  }
})

const nothingKept = Evaluator.layerScripted((request) =>
  Object.fromEntries(Object.keys(request.questions).map((id) => [id, { probability: 0.05 }]))
) as Layer.Layer<never>

test("gather plans on a head whose recent history contains a merge", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-gather-merge-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const row = (head: Row, name: string, parentCommitIds: Array<string>): Row => ({
    ...head,
    changeId: name.repeat(32),
    commitId: name.repeat(40),
    parentCommitIds
  })
  const gathered = await (await gathering(root, undefined, {
    history: (head) => {
      const base = row(head, "1", ["0".repeat(40)]), side = row(head, "2", [base.commitId])
      const main = row(head, "3", [base.commitId]), merge = row(head, "4", [main.commitId, side.commitId])
      return [base, side, main, merge, { ...head, parentCommitIds: [merge.commitId] }]
    }
  }))(nothingKept)
  assert.equal(gathered._tag, "Success", JSON.stringify(gathered))
  const context = gathered._tag === "Success" ? gathered.success : undefined
  assert.deepEqual(context?.history.map((entry) => entry.commitId), ["4".repeat(40), "a".repeat(40)])
  assert.equal(context?.head.commitId, "a".repeat(40))
})

test("a planning policy that cannot work is the operator's to fix, not a stale source", async (t) => {
  // `stale_revision` tells the correction loop to plan again, which cannot change any of these.
  const root = await mkdtemp(join(tmpdir(), "planning-gather-faults-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const wikiCheck = {
    id: "wiki",
    target: "//:wiki",
    flow: "checks/wiki",
    tier: "slow" as const,
    required: true
  }
  for (
    const [site, variation] of [
      ["memory_budget_invalid", { policy: { historyLimit: 0 } }],
      ["memory_budget_invalid", { policy: { maxMemoryBytes: 1 } }],
      ["wiki_check_without_wiki", { policy: { wiki: false, checks: [wikiCheck] } }],
      ["context_over_budget", { history: (head) => [{ ...head, description: "x".repeat(129 * 1024) }] }]
    ] satisfies ReadonlyArray<readonly [string, Variation]>
  ) {
    const gathered = await (await gathering(root, undefined, variation))(nothingKept)
    assert.equal(gathered._tag, "Failure", site)
    const error = gathered._tag === "Failure" ? gathered.failure : undefined
    assert.ok(error instanceof CodingError, site)
    assert.equal(error.code, "check_configuration", `${site}: ${error.message}`)
    assert.match(error.message, new RegExp(site))
  }
})

test("gather plans with accepted coding learnings only, and they change the memory revision", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-gather-learnings-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const attempt = await gathering(root)
  const seeded = (notes: ReadonlyArray<readonly [string, "pending" | "accepted" | "rejected"]>) =>
    Layer.effectDiscard(Effect.gen(function*() {
      const store = yield* MemoryStore.MemoryStore
      for (const [id, status] of notes) {
        yield* store.putNote({
          namespace: learningNamespace,
          id,
          text: `lesson ${id}`,
          tags: [],
          provenance: {},
          status
        })
      }
      // A note outside the coding namespace never reaches planning.
      yield* store.putNote({ namespace: "user:cli", id: "other", text: "other", tags: [], provenance: {} })
    })).pipe(Layer.provideMerge(TestMemory.layer), Layer.orDie)
  const none = await attempt(keepNothing, seeded([["pending", "pending"], ["rejected", "rejected"]]))
  const some = await attempt(keepNothing, seeded([["pending", "pending"], ["accepted", "accepted"]]))
  assert.equal(none._tag, "Success")
  assert.equal(some._tag, "Success")
  if (none._tag !== "Success" || some._tag !== "Success") return
  assert.equal("learnings" in none.success, false)
  assert.deepEqual(some.success.learnings, [{ id: "accepted", text: "lesson accepted" }])
  assert.notEqual(some.success.memoryRevision, none.success.memoryRevision)
  // Learnings reach the planner only as opening memory, through the step's
  // relevance reading; the prompt never carries them past that gate.
  assert.equal(planningPrompt({ context: some.success }).includes("lesson accepted"), false)
  assert.equal(planningPrompt({ context: some.success }).includes("\"learnings\""), false)
  assert.deepEqual(planningMemory({ context: some.success }), [
    { origin: "recall", bank: "flow:coding", key: "accepted", text: "lesson accepted" }
  ])
  assert.deepEqual(planningMemory({ context: none.success }), [])
})

test("gather keeps the newest accepted learnings within the memory budget", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-gather-learning-budget-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const attempt = await gathering(root)
  const many = Layer.effectDiscard(Effect.gen(function*() {
    const store = yield* MemoryStore.MemoryStore
    for (let index = 0; index < 25; index++) {
      yield* store.putNote({
        namespace: learningNamespace,
        id: `lesson-${String(index).padStart(2, "0")}`,
        text: "x".repeat(4_000),
        tags: [],
        provenance: {}
      })
    }
  })).pipe(Layer.provideMerge(TestMemory.layer), Layer.orDie)
  const gathered = await attempt(keepNothing, many)
  assert.equal(gathered._tag, "Success")
  const ids = gathered._tag === "Success" ? gathered.success.learnings?.map((learning) => learning.id) ?? [] : []
  // 48 KiB default budget holds eleven 4 KB notes: the newest, oldest first.
  assert.ok(ids.length > 0 && ids.length < 20, String(ids.length))
  assert.deepEqual(
    ids,
    Array.from({ length: ids.length }, (_, i) => `lesson-${String(25 - ids.length + i).padStart(2, "0")}`)
  )
})

test("gather fails unavailable when accepted learnings cannot be read", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planning-gather-learning-down-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const gathered = await (await gathering(root))(keepNothing, MemoryStore.layerNoop())
  assert.equal(gathered._tag, "Failure")
  const error = gathered._tag === "Failure" ? gathered.failure : undefined
  assert.ok(error instanceof CodingError)
  assert.equal(error.code, "unavailable")
  assert.match(error.message, /learnings are unreadable: listNotes is unavailable/)
})
