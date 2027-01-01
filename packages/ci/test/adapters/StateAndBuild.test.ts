import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import * as Fs from "node:fs"
import * as Path from "node:path"
import {
  type BuildEngine,
  loadBuildEngine,
  lookupRecords,
  materializeBundle,
  proofOf,
  runSynthesized
} from "../../src/adapters/Build.ts"
import { makeBuildRunner } from "../../src/adapters/Runner.ts"
import { layerJournal, openState, TABLES } from "../../src/adapters/State.ts"
import {
  answer,
  type Commit,
  EMPTY_OUTPUTS,
  type Graph,
  initialState,
  type State,
  stateDigest,
  subjectAt,
  subjectDigest
} from "../../src/chain/index.ts"
import * as DeriveFlow from "../../src/execution/DeriveFlow.ts"
import { lowerGraph } from "../../src/generate/Render.ts"
import { Journal, Observation, RunnerError } from "../../src/ports/index.ts"
import { commitAt, everything, HOST, inspectionOf, simpleWorld } from "../chain/harness.ts"
import { lineageFor, lineInit, observation, ports, store, temp } from "../execution/host.ts"

const init = lineInit()
const lineage = lineageFor(init)
const world = simpleWorld(2)
const commits = Array.from({ length: 4 }, (_, i) => commitAt(i))

describe("the l1 store (P06)", () => {
  it.effect("keeps only l1 tables and publishes blobs atomically, refusing a torn write", () =>
    Effect.gen(function*() {
      const db = store()
      const names = db.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
        .map((row) => String(row["name"]))
      expect(names).toEqual([...TABLES].sort())
      const bytes = new TextEncoder().encode("hello")
      const digest = yield* db.putBlob(bytes)
      expect(yield* db.putBlob(bytes)).toBe(digest)
      expect(new TextDecoder().decode((yield* db.getBlob(digest))!)).toBe("hello")
      const torn = Effect.runSync(
        openState(temp("torn"), { write: (handle, data) => Fs.writeSync(handle, data.subarray(1)) })
      )
      expect((yield* Effect.flip(torn.putBlob(bytes))).reason).toBe("corrupt_write")
      expect(Fs.readdirSync(Path.join(torn.directory, "blobs", "tmp"))).toEqual([])
      const failing = Effect.runSync(openState(temp("io"), {
        write: () => {
          throw new Error("disk full")
        }
      }))
      expect((yield* Effect.flip(failing.putBlob(bytes))).reason).toBe("io")
      const file = Path.join(temp("file"), "plain")
      Fs.writeFileSync(file, "")
      expect((yield* Effect.flip(openState(file))).reason).toBe("io")
    }))

  it.effect("survives a crash at every boundary with one logical step, and rebuilds corrupt or lost state", () =>
    Effect.gen(function*() {
      const directory = temp("restart")
      const db = Effect.runSync(openState(directory))
      const layer = ports(db, { observation: observation(world, () => commits) })
      for (const commit of commits.slice(0, 2)) yield* DeriveFlow.deriveCommit(init, commit).pipe(Effect.provide(layer))
      const committed = (yield* db.journal.load(lineage))!
      // A replayed commit of a committed step (a crash before its acknowledgment) is a no-op.
      const steps = () => db.db.prepare("SELECT COUNT(*) AS n FROM l1_step").get()
      const before = steps()
      const previous = db.db.prepare("SELECT before FROM l1_step ORDER BY seq DESC LIMIT 1").get()!["before"] as string
      yield* db.journal.commit({
        before: previous,
        state: committed,
        verdict: null,
        decision: null,
        requests: [],
        facts: []
      })
      expect(steps()).toEqual(before)
      const stale = yield* Effect.flip(db.journal.commit({
        before: previous,
        state: initialState(init),
        verdict: null,
        decision: null,
        requests: [],
        facts: []
      }))
      expect(stale.reason).toBe("conflict")
      // An orphaned temporary blob (a crash mid-write) is swept on reopen.
      Fs.writeFileSync(Path.join(directory, "blobs", "tmp", "orphan.tmp"), "x")
      db.close()
      const reopened = Effect.runSync(openState(directory))
      expect(yield* reopened.recover()).toEqual({ temporaries: 1, dropped: [] })
      expect(yield* reopened.journal.load(lineage)).toEqual(committed)
      // Effects are accepted at most once, and unknown until settled.
      expect(yield* reopened.claimEffect(lineage, "k")).toEqual({ status: "new" })
      expect(yield* reopened.claimEffect(lineage, "k")).toEqual({ status: "unknown" })
      yield* reopened.settleEffect(lineage, "k", "first")
      yield* reopened.settleEffect(lineage, "k", "second")
      expect(yield* reopened.claimEffect(lineage, "k")).toEqual({ status: "settled", result: "first" })
      // A corrupt blob is dropped, never served, and the line reads as corrupt until rebuilt from Git.
      const row = reopened.db.prepare("SELECT blob FROM l1_line WHERE lineage = ?").get(lineage)!
      const blob = Path.join(directory, "blobs", String(row["blob"]).slice(0, 2), String(row["blob"]))
      Fs.chmodSync(blob, 0o644)
      Fs.writeFileSync(blob, "{}")
      expect((yield* Effect.flip(reopened.journal.load(lineage))).reason).toBe("corrupt")
      expect((yield* reopened.recover()).dropped).toEqual([row["blob"]])
      const other = yield* reopened.putBlob(new TextEncoder().encode(JSON.stringify(initialState(init))))
      reopened.db.prepare("UPDATE l1_line SET blob = ? WHERE lineage = ?").run(other, lineage)
      expect((yield* Effect.flip(reopened.journal.load(lineage))).reason).toBe("corrupt")
      yield* reopened.forget(lineage)
      expect(yield* reopened.journal.load(lineage)).toBe(null)
      const rebuilt = ports(reopened, { observation: observation(world, () => commits) })
      for (const commit of commits.slice(0, 2)) {
        yield* DeriveFlow.deriveCommit(init, commit).pipe(Effect.provide(rebuilt))
      }
      const again = (yield* reopened.journal.load(lineage))!
      expect(again.spine.map((e) => e.oid)).toEqual(["c0", "c1"])
      expect([again.safeHead, again.proofs]).toEqual([null, []])
      // An outbox record that no longer decodes is skipped, not delivered.
      reopened.db.prepare("INSERT INTO l1_outbox VALUES (?, 'bad', 99, 0, '{\"kind\":\"nope\"}', 0)").run(lineage)
      expect(yield* reopened.journal.outbox(lineage)).toEqual([])
      const viaLayer = yield* Effect.gen(function*() {
        return yield* Journal
      }).pipe(Effect.provide(layerJournal(reopened)))
      expect(yield* viaLayer.load(lineage)).toEqual(again)
      // Derivation is deterministic: the line rebuilt from Git is the line that was lost.
      expect(stateDigest(again)).toBe(stateDigest(committed))
    }))

  it.effect("fails a commit whose blob cannot be written", () =>
    Effect.gen(function*() {
      const db = Effect.runSync(openState(temp("full"), {
        write: () => {
          throw new Error("disk full")
        }
      }))
      const failed = yield* Effect.flip(db.journal.commit({
        before: "x",
        state: initialState(init),
        verdict: null,
        decision: null,
        requests: [],
        facts: []
      }))
      expect(failed.reason).toBe("unavailable")
    }))
})

const graphOf = (declarations: ReadonlyArray<readonly [string, string]>): Graph => ({
  inventory: "i",
  rulesVersion: "r",
  labels: "l",
  deterministicEdges: "e",
  required: [],
  units: [
    { id: "lib", rule: "shell", attrs: "a", deps: [], inputs: "x", outputs: "y", boundary: "hard", capabilities: "c" },
    {
      id: "app",
      rule: "shell",
      attrs: "a",
      deps: ["lib"],
      inputs: "x",
      outputs: "y",
      boundary: "hard",
      capabilities: "c"
    }
  ],
  declarations: declarations.map(([a, b]) => [a, b] as [string, string])
})

const engineDir = Path.resolve(import.meta.dirname, "../../../smithers/build/build-cli")

/** A checkout whose own declarations would write a canary if anything evaluated them. */
const untrusted = () => {
  const root = temp("untrusted")
  const checkout = Path.join(root, "checkout")
  const canary = Path.join(root, "canary")
  const evil = `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(canary)}, "ran")\n`
  Fs.mkdirSync(Path.join(checkout, ".smithers"), { recursive: true })
  Fs.writeFileSync(Path.join(checkout, "PACKAGE.ts"), `${evil}export const Package = {}\n`)
  Fs.writeFileSync(Path.join(checkout, ".smithers", "WORKSPACE.ts"), `${evil}export const Workspace = {}\n`)
  Fs.writeFileSync(Path.join(checkout, "input.txt"), "ok\n")
  return { root, checkout, canary }
}

describe("private out-of-tree materialization (P02)", () => {
  it("lowers a graph into a content-addressed bundle, refusing what it cannot lower", () => {
    const location = { hostStateDir: "/state", tenant: "acme", repo: "org/app" }
    const lowered = lowerGraph(graphOf([["lib", "true"], ["app", "cat input.txt"]]), location)
    const bundle = Result.getOrThrow(lowered)
    expect(bundle.path).toBe(`/state/acme/org%2Fapp/bundles/${bundle.digest}.WORKSPACE.smithers`)
    expect(bundle.content.indexOf("const unit0")).toBeLessThan(bundle.content.indexOf("const unit1"))
    expect(bundle.content).toContain(`data: [repository, unit0]`)
    const failures = [
      lowerGraph(graphOf([["lib", "true"]]), location),
      lowerGraph(graphOf([["lib", "true"], ["app", "x"]]), { ...location, tenant: ".." }),
      lowerGraph({
        ...graphOf([["lib", "true"], ["app", "x"]]),
        units: graphOf([]).units.map((u) => ({ ...u, deps: [u.id === "lib" ? "app" : "lib"] }))
      }, location),
      lowerGraph({
        ...graphOf([["lib", "true"], ["app", "x"]]),
        units: [{ ...graphOf([]).units[1]!, deps: ["ghost"] }]
      }, { ...location, repo: "" })
    ]
    expect(failures.map((f) => Result.isFailure(f) && f.failure.message)).toEqual([
      "No command is declared for app.",
      "The bundle needs a tenant and a repository name.",
      "The graph's dependencies are not acyclic and closed.",
      "The bundle needs a tenant and a repository name."
    ])
    expect(Result.isFailure(lowerGraph({ ...graphOf([["app", "x"]]), units: [graphOf([]).units[1]!] }, location))).toBe(
      true
    )
  })

  it.effect("never evaluates a malicious repository declaration in synthesized mode", () =>
    Effect.gen(function*() {
      const { canary, checkout, root } = untrusted()
      const engine = yield* loadBuildEngine(engineDir)
      const location = { hostStateDir: Path.join(root, "state"), tenant: "acme", repo: "app" }
      const bundle = yield* materializeBundle(graphOf([["lib", "true"], ["app", "cat input.txt"]]), location)
      expect(Fs.statSync(bundle.path).mode & 0o222).toBe(0)
      expect(bundle.path.startsWith(checkout)).toBe(false)
      expect(yield* materializeBundle(graphOf([["lib", "true"], ["app", "cat input.txt"]]), location)).toEqual(bundle)
      const before = Fs.readdirSync(checkout, { recursive: true }).sort()
      const evidence = yield* runSynthesized(engine, {
        checkout,
        bundle,
        targets: ["//:app"],
        cache: true,
        environment: { PATH: String(process.env["PATH"]), HOME: root }
      })
      expect(Fs.existsSync(canary)).toBe(false)
      expect(Fs.readdirSync(checkout, { recursive: true }).sort()).toEqual(before)
      expect(evidence.targets.map((t) => [t.label, t.status])).toEqual([["//:lib", "passed_fresh"], [
        "//:app",
        "passed_fresh"
      ]])
      const records = lookupRecords(evidence, {
        lineage,
        epoch: 0,
        oid: "c1",
        decisionId: "d",
        obligationOf: (u) => `o-${u}`
      })
      expect(records.map((r) => [r.target, r.obligation, r.actualOutcome, r.source])).toEqual([
        ["lib", "o-lib", "miss", "strict_bazel"],
        ["app", "o-app", "miss", "strict_bazel"]
      ])
      const proof = proofOf(evidence, {
        subject: {
          lineage,
          epoch: 0,
          oid: "c1",
          tree: "t",
          parents: [],
          obligations: "o",
          graph: "g",
          plan: "p",
          inputs: "i",
          tools: "t",
          platform: "p",
          env: "e",
          rules: "r",
          trust: "t"
        },
        units: [{ id: "app", inputs: "app-inputs", outputs: "app-outputs" }],
        required: ["o-app"],
        issuer: HOST,
        issuedSeq: 1,
        fresh: true,
        observed: new Map([["app", "app-inputs"]]),
        proofs: []
      })
      expect(proof.rows.map((row) => [row.unit, row.status, row.tries])).toEqual([["lib", "passed_fresh", ["pass"]], [
        "app",
        "passed_fresh",
        ["pass"]
      ]])
      expect(proof.processExit).toBe(0)
      // Each row carries the inputs observed on the executed checkout, or, unobserved, the engine's own effective-input
      // digest, which no plan's inputs equal; a run that stored nothing attests the fixed empty-outputs digest.
      const [lib, app] = proof.rows
      expect(app!.inputs).toBe("app-inputs")
      expect(lib!.inputs).toBe(evidence.targets[0]!.inputs)
      expect(app!.key).toBe(evidence.targets[1]!.key)
      expect(app!.outputs).toBe(evidence.targets[1]!.outputs ?? EMPTY_OUTPUTS)
      // A corrupted bundle is rewritten from the graph before anything reads it.
      Fs.chmodSync(bundle.path, 0o644)
      Fs.writeFileSync(bundle.path, "tampered")
      yield* materializeBundle(graphOf([["lib", "true"], ["app", "cat input.txt"]]), location)
      expect(Fs.readFileSync(bundle.path, "utf8")).toBe(bundle.content)
    }))

  it.effect("refuses a discovery that read the checkout, an engine that fails and contradictory evidence", () =>
    Effect.gen(function*() {
      const { checkout, root } = untrusted()
      const location = { hostStateDir: Path.join(root, "state"), tenant: "acme", repo: "app" }
      const bundle = yield* materializeBundle(graphOf([["lib", "true"], ["app", "true"]]), location)
      const options = { checkout, bundle, targets: ["//:app"], cache: true, environment: {} }
      const walked: BuildEngine = {
        discover: async () => ({ packageFiles: ["PACKAGE.ts"] }),
        runWithEvidence: async () => ({ evidence: {} })
      }
      expect((yield* Effect.flip(runSynthesized(walked, options))).reason).toBe("repo_declarations")
      const lying: BuildEngine = {
        ...walked,
        discover: async () => ({ packageFiles: [], ignoreRepoDeclarations: true })
      }
      expect((yield* Effect.flip(runSynthesized(lying, options))).reason).toBe("evidence")
      const down: BuildEngine = { ...lying, discover: () => Promise.reject(new Error("down")) }
      expect((yield* Effect.flip(runSynthesized(down, options))).reason).toBe("unavailable")
      expect((yield* Effect.flip(loadBuildEngine(temp("empty")))).reason).toBe("unavailable")
      expect((yield* Effect.flip(materializeBundle(graphOf([]), location))).reason).toBe("unsupported")
      const blocked = Path.join(root, "blocked")
      Fs.writeFileSync(blocked, "")
      expect(
        (yield* Effect.flip(
          materializeBundle(graphOf([["lib", "true"], ["app", "true"]]), { ...location, hostStateDir: blocked })
        ))
          .reason
      ).toBe("io")
    }))

  it.effect("measures and probes a line through the runner port with attested evidence", () =>
    Effect.gen(function*() {
      const { canary, checkout, root } = untrusted()
      const engine = yield* loadBuildEngine(engineDir)
      const db = store()
      // `u0` is a dependency no workflow requires: its lookups belong to no obligation.
      const declared = (commit: Commit, failing: boolean) => ({
        ...inspectionOf(world, commit),
        workflows: inspectionOf(world, commit).workflows.map((workflow) => ({ ...workflow, units: ["u1"] })),
        declarations: [["u0", "true"], ["u1", failing ? "false" : "cat input.txt"]] as Array<[string, string]>
      })
      let failing = false
      const observe = observation(world, () => commits, (reply) => reply, (commit) => declared(commit, failing))
      const layer = Layer.mergeAll(Layer.succeed(Journal, db.journal), Layer.succeed(Observation, observe))
      for (const commit of commits.slice(0, 2)) yield* DeriveFlow.deriveCommit(init, commit).pipe(Effect.provide(layer))
      const recorded: Array<string> = []
      const stateOf = () => Effect.map(Effect.orDie(db.journal.load(lineage)), (state) => state!)
      const runner = makeBuildRunner({
        engine,
        issuer: everything.id,
        platform: "linux-x64",
        hostStateDir: Path.join(root, "state"),
        environment: { PATH: String(process.env["PATH"]), HOME: root },
        state: stateOf,
        checkoutOf: () => Effect.succeed(checkout),
        record: (records) =>
          Effect.sync(() => recorded.push(...records.map((r) => `${r.target}:${r.obligation === r.target}`)))
      })
      const state: State = yield* stateOf()
      const entry = state.spine[1]!
      const subject = subjectDigest(subjectAt(state, entry))
      const measured = yield* runner.measure("k", { kind: "measure", subject, units: ["u0", "u1"], fresh: false })
      expect(measured.subject).toBe(subject)
      expect((measured.payload as { rows: ReadonlyArray<{ status: string }> }).rows.map((r) => r.status)).toEqual([
        "passed_fresh",
        "passed_fresh"
      ])
      expect(recorded).toEqual(["u0:true", "u1:false"])
      expect(
        (yield* Effect.flip(runner.measure("k", { kind: "measure", subject: "nope", units: [], fresh: true }))).reason
      )
        .toBe("lost")
      const pass = yield* runner.probe("p", { kind: "probe", bracket: "b", oid: "c1", predicate: "q" })
      expect(pass.payload).toEqual({ outcome: "pass", fingerprint: null })
      failing = true
      yield* DeriveFlow.deriveCommit(init, commits[2]!).pipe(Effect.provide(layer))
      const fail = yield* runner.probe("p", { kind: "probe", bracket: "b", oid: "c2", predicate: "q" })
      expect(fail.payload).toMatchObject({ outcome: "fail" })
      const broken = makeBuildRunner({
        engine: { ...engine, discover: () => Promise.reject(new Error("down")) },
        issuer: HOST,
        platform: "linux-x64",
        hostStateDir: Path.join(root, "state"),
        environment: {},
        state: stateOf,
        checkoutOf: () => Effect.succeed(checkout),
        record: () => Effect.void
      })
      expect((yield* broken.probe("p", { kind: "probe", bracket: "b", oid: "c2", predicate: "q" })).payload).toEqual({
        outcome: "infra",
        fingerprint: null
      })
      const next = yield* stateOf()
      const nextSubject = subjectDigest(subjectAt(next, next.spine[2]!))
      expect(
        (yield* Effect.flip(broken.measure("k", { kind: "measure", subject: nextSubject, units: ["u0"], fresh: true })))
          .reason
      )
        .toBe("unavailable")
      const unlowered = makeBuildRunner({
        engine,
        issuer: HOST,
        platform: "linux-x64",
        hostStateDir: Path.join(root, "state"),
        environment: {},
        state: () => Effect.succeed({ ...next, graph: { ...next.graph!, declarations: [] } }),
        checkoutOf: () => Effect.fail(new RunnerError({ reason: "unavailable", key: "x" })),
        record: () => Effect.void
      })
      expect(
        (yield* Effect.flip(unlowered.probe("p", { kind: "probe", bracket: "b", oid: "c2", predicate: "q" }))).reason
      )
        .toBe("unavailable")
      expect(Fs.existsSync(canary)).toBe(false)
    }))
})
