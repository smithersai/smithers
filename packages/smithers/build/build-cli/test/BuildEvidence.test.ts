/**
 * Attested execution evidence (ADR-03, ADR-05, P16, C01): `Build.runWithEvidence`
 * records every target's full resolved key, effective inputs, output and
 * witness digests and fresh-or-reused status as it settles, with one
 * structured cache lookup row per lookup (normal hits and misses included),
 * `notReused`/`notStored` bridged into typed cause fingerprints. A quarantined
 * key is fenced before any tier is read, and a cold execution reads no cache
 * entry at all.
 */
import * as Execution from "@smthrs/targets/Execution"
import * as ExecutionEvidence from "@smthrs/targets/ExecutionEvidence"
import { Effect } from "effect"
import * as Schema from "effect/Schema"
import * as NodeChildProcess from "node:child_process"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as NodePath from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import * as Build from "../src/Build.ts"
import { type CacheTelemetryEvent, openCache } from "../src/Cache.ts"
import * as CacheQuarantine from "../src/CacheQuarantine.ts"
import type * as Executor from "../src/Executor.ts"
import * as EvidenceLedger from "../src/internal/EvidenceLedger.ts"
import * as ExecutionTap from "../src/internal/ExecutionTap.ts"
import * as ObservedReads from "../src/internal/ObservedReads.ts"
import * as Runner from "../src/internal/PackageRunner.ts"
import * as PackageDiscovery from "../src/PackageDiscovery.ts"
import * as PackageExec from "../src/PackageExec.ts"
import { PackageIndex } from "../src/PackageIndex.ts"
import * as PackageLoader from "../src/PackageLoader.ts"
import { write } from "./helpers/WriteFile.ts"

const temporaryDirectories: Array<string> = []
afterAll(async () => {
  await Promise.all(temporaryDirectories.map((directory) => Fs.rm(directory, { recursive: true, force: true })))
})

const temporary = async (prefix: string): Promise<string> => {
  const directory = await Fs.realpath(await Fs.mkdtemp(NodePath.join(Os.tmpdir(), prefix)))
  temporaryDirectories.push(directory)
  return directory
}

const hex = /^[0-9a-f]{64}$/

/** A workspace whose `check` reads `input.txt` through the `sources` group; `broken` always fails. */
const fixture = async (): Promise<string> => {
  const root = await temporary("smthrs-build-evidence-")
  await write(
    root,
    "WORKSPACE.ts",
    `import { Smithers as S } from "@smthrs/targets"
const packageJson = S.file("//package.json")
export const Workspace = S.Workspace("evidence", {
  repository: "git+https://example.invalid/evidence.git",
  cache: S.Cache({ directory: ".flows" }),
  runtime: S.Runtime.Node({ version: "26" }),
  packageManager: S.PackageManager.Yarn({ manifest: packageJson, lockfile: S.file("//yarn.lock") }),
  nodeModules: S.Npm.NodeModules({ packageJson }),
  host: S.Host({ bins: ["sh"] })
})
`
  )
  await write(
    root,
    "PACKAGE.ts",
    `import { Smithers as S } from "@smthrs/targets"
const sources = S.Filegroup({ srcs: [S.file("input.txt")] })
const check = S.Shell.Test({ shell: "grep -q first input.txt || grep -q second input.txt", data: [sources] })
const broken = S.Shell.Test({ shell: "exit 3" })
const hello = S.Shell.Run({ shell: "true" })
const build = S.Shell.Build({ shell: "mkdir -p dist && printf built > dist/a.txt", outDirs: ["dist"] })
const materialized = S.Materialize(build)
export const Package = S.Package({ targets: { sources, check, broken, hello, build, materialized } })
`
  )
  await write(root, "input.txt", "first\n")
  await write(root, "package.json", `${JSON.stringify({ name: "evidence", private: true })}\n`)
  await write(root, "yarn.lock", "# yarn lockfile v1\n")
  NodeChildProcess.execFileSync("git", ["-C", root, "init", "-q"])
  return root
}

const lookupOf = (evidence: ExecutionEvidence.ExecutionEvidence, label: string) =>
  evidence.lookups.find((lookup) => lookup.label === label)
const rowOf = (evidence: ExecutionEvidence.ExecutionEvidence, label: string) =>
  evidence.targets.find((row) => row.label === label)

describe("Build.runWithEvidence", () => {
  it("records complete resolved keys and a lookup row for every normal miss and hit", async () => {
    const root = await fixture()
    const session = Build.open({ workspace: root })
    const first = await session.runWithEvidence({ targets: ["//:check"] })
    expect(Schema.is(Execution.Receipt)(first.receipt)).toBe(true)
    expect(first.evidence.session).toBe(session.id)
    expect(first.evidence.cold).toBe(false)
    expect(first.evidence.ok).toBe(true)
    expect(first.evidence.patterns).toEqual(["//:check"])
    expect(first.evidence.receipt).toBe(ExecutionTap.digestOf(first.receipt))
    expect(first.evidence.targets.map((row) => row.label).sort()).toEqual(["//:check", "//:sources"])
    for (const row of first.evidence.targets) {
      // Never a blank or abbreviated keyPreview: the key the target actually ran under.
      expect(row.key).toMatch(hex)
      expect(row.plannedKey).toMatch(hex)
      expect(row.key).toBe(first.receipt.results.find((result) => result.label === row.label)!.key)
      expect(row).toMatchObject({ runStatus: "ran", status: "passed_fresh", fresh: true })
      expect(row.outputs).toMatch(hex)
      expect(row.inputs).toMatch(hex)
    }
    expect(rowOf(first.evidence, "//:check")!.dependencies).toEqual(["//:sources"])
    expect(first.evidence.lookups.map((lookup) => lookup.sequence)).toEqual([0, 1])
    for (const lookup of first.evidence.lookups) {
      expect(lookup).toMatchObject({
        session: session.id,
        source: "strict_bazel",
        outcome: "miss",
        expectedReuse: true,
        cause: { kind: "first_run", fingerprint: EvidenceLedger.causeFingerprint("first_run") },
        publication: "stored"
      })
      expect(lookup.inputFingerprint).toBe(rowOf(first.evidence, lookup.label)!.inputs)
    }

    const second = await session.runWithEvidence({ targets: ["//:check"] })
    expect(second.evidence.session).toBe(session.id)
    for (const row of second.evidence.targets) {
      const before = rowOf(first.evidence, row.label)!
      expect(row.attempts).toEqual([{ attempt: 1, status: "reused", exitCode: null, durationMs: row.durationMs }])
      expect(row).toMatchObject({ runStatus: "hit", status: "reused", fresh: false, key: before.key })
      // A reuse replays exactly the output the fresh run stored.
      expect(row.outputs).toBe(before.outputs)
      expect(row.inputs).toBe(before.inputs)
    }
    for (const lookup of second.evidence.lookups) {
      expect(lookup).toMatchObject({
        outcome: "hit",
        cause: { kind: "expected_hit" },
        publication: "not_applicable",
        expectedReuse: true
      })
    }
    await session.close()
  }, 120_000)

  it("bridges a notReused diagnostic into a typed cause with a stable fingerprint", async () => {
    const root = await fixture()
    const probe = (): Promise<Build.Attested> => Build.runWithEvidence({ workspace: root }, { targets: ["//:check"] })
    await probe()
    await write(root, "input.txt", "second\n")
    const changed = await probe()
    const lookup = lookupOf(changed.evidence, "//:check")!
    expect(lookup).toMatchObject({ outcome: "miss", cause: { kind: "inputs_changed" }, publication: "stored" })
    expect(lookup.notReusedReason).toContain("input.txt")
    expect(lookup.cause.fingerprint).toBe(EvidenceLedger.causeFingerprint("inputs_changed", lookup.notReusedReason))
    await write(root, "input.txt", "first\n")
    // The first content is still stored: returning to it is a hit, not a miss.
    const back = await probe()
    expect(lookupOf(back.evidence, "//:check")).toMatchObject({ outcome: "hit" })
    await write(root, "input.txt", "second\nsecond\n")
    const again = await probe()
    const recurring = lookupOf(again.evidence, "//:check")!
    expect(recurring.cause.kind).toBe("inputs_changed")
    // The same cause on another edit groups under the same fingerprint.
    expect(recurring.notReusedReason).toBe(lookup.notReusedReason)
    expect(recurring.cause.fingerprint).toBe(lookup.cause.fingerprint)
  }, 120_000)

  it("records a cold execution that reads no cache and reuses nothing", async () => {
    const root = await fixture()
    await Build.runWithEvidence({ workspace: root }, { targets: ["//:check"] })
    const warm = await Build.runWithEvidence({ workspace: root }, { targets: ["//:check"] })
    // The reads are counted at the outermost store, not assumed from the request.
    expect(warm.evidence.cacheReads).toBeGreaterThan(0)
    const cold = await Build.runWithEvidence({ workspace: root }, { targets: ["//:check"], cache: false })
    expect(cold.evidence.cold).toBe(true)
    expect(cold.evidence.cacheReads).toBe(0)
    expect(cold.evidence.targets.every((row) => row.status === "passed_fresh")).toBe(true)
    expect(cold.evidence.lookups.length).toBeGreaterThan(0)
    for (const lookup of cold.evidence.lookups) {
      expect(lookup).toMatchObject({ outcome: "bypassed", cause: { kind: "cold_bypass" }, expectedReuse: false })
    }
  }, 120_000)

  it("fences a quarantined key through the session and keeps the quarantine scope in the request digest", async () => {
    const root = await fixture()
    const ledger = CacheQuarantine.memoryLedger()
    const scope = { partition: "tenant-a", generation: "g1" }
    const warm = await Build.runWithEvidence({ workspace: root }, {
      targets: ["//:check"],
      quarantine: { ledger, scope }
    })
    const key = rowOf(warm.evidence, "//:check")!.key
    await ledger.quarantineKey(scope, key, "false hit")
    const fenced = await Build.runWithEvidence({ workspace: root }, {
      targets: ["//:check"],
      quarantine: { ledger, scope }
    })
    expect(lookupOf(fenced.evidence, "//:check")).toMatchObject({ outcome: "fenced", cause: { kind: "quarantined" } })
    expect(rowOf(fenced.evidence, "//:check")).toMatchObject({ status: "passed_fresh", key })
    expect(lookupOf(fenced.evidence, "//:sources")).toMatchObject({ outcome: "hit" })
    const other = await Build.runWithEvidence({ workspace: root }, {
      targets: ["//:check"],
      quarantine: { ledger, scope: { ...scope, partition: "tenant-b" } }
    })
    expect(lookupOf(other.evidence, "//:check")).toMatchObject({ outcome: "hit" })
    expect(other.evidence.request).not.toBe(fenced.evidence.request)
  }, 120_000)

  it("never reports a publication the quarantine refused as stored", async () => {
    const root = await fixture()
    const ledger = CacheQuarantine.memoryLedger()
    const scope = { partition: "tenant-a", generation: "g1" }
    // Learn the key in another partition, then quarantine it in this one before it is ever published here.
    const learned = await Build.runWithEvidence({ workspace: root }, {
      targets: ["//:check"],
      quarantine: { ledger, scope: { ...scope, partition: "tenant-b" } }
    })
    const key = rowOf(learned.evidence, "//:check")!.key
    await ledger.quarantineKey(scope, key, "false hit")
    const refused = await Build.runWithEvidence({ workspace: root }, {
      targets: ["//:check"],
      quarantine: { ledger, scope }
    })
    expect(rowOf(refused.evidence, "//:check")).toMatchObject({ status: "passed_fresh", key, outputs: null })
    expect(lookupOf(refused.evidence, "//:check")).toMatchObject({
      outcome: "fenced",
      publication: "fenced",
      notStoredReason: "a quarantine fenced its key",
      notStoredFingerprint: EvidenceLedger.causeFingerprint("fenced", "a quarantine fenced its key")
    })
    expect(refused.receipt.results.find((result) => result.label === "//:check")).toMatchObject({
      status: "ran",
      notStored: "a quarantine fenced its key"
    })
    // The unfenced dependency is still reused and stored nothing new.
    expect(lookupOf(refused.evidence, "//:sources")).toMatchObject({ outcome: "hit", publication: "not_applicable" })
  }, 120_000)

  it("keeps a quarantined generation's entries fenced after the generation is bumped", async () => {
    const root = await fixture()
    const ledger = CacheQuarantine.fileLedger(NodePath.join(root, ".flows", "quarantine"))
    const g1 = { partition: "tenant-a", generation: "g1" }
    const g2 = { ...g1, generation: "g2" }
    const probe = (scope: CacheQuarantine.Scope) =>
      Build.runWithEvidence({ workspace: root }, { targets: ["//:check"], quarantine: { ledger, scope } })
    await probe(g1)
    expect((await probe(g1)).evidence.lookups.map((lookup) => lookup.outcome)).toEqual(["hit", "hit"])
    await ledger.quarantineGeneration(g1, "poisoned generation")
    // The bumped generation still refuses every entry the fenced generation published.
    const bumped = await probe(g2)
    expect(bumped.evidence.lookups.map((lookup) => lookup.outcome)).toEqual(["fenced", "fenced"])
    // Its honest rebuild publishes under g2, which is not fenced.
    expect(bumped.evidence.lookups.map((lookup) => lookup.publication)).toEqual(["stored", "stored"])
    expect((await probe(g2)).evidence.lookups.map((lookup) => lookup.outcome)).toEqual(["hit", "hit"])
    // The fenced generation itself can neither read nor publish.
    const old = await probe(g1)
    expect(old.evidence.lookups.map((lookup) => [lookup.outcome, lookup.publication])).toEqual([
      ["fenced", "fenced"],
      ["fenced", "fenced"]
    ])
  }, 180_000)

  it("attests a failure, and independent probe sessions run concurrently", async () => {
    const [left, right] = await Promise.all([fixture(), fixture()])
    const [a, b, failed] = await Promise.all([
      Build.runWithEvidence({ workspace: left }, { targets: ["//:check"] }),
      Build.runWithEvidence({ workspace: right }, { targets: ["//:check"] }),
      Build.runWithEvidence({ workspace: left }, { targets: ["//:broken"] })
    ])
    expect(new Set([a.evidence.session, b.evidence.session, failed.evidence.session]).size).toBe(3)
    expect(a.evidence.lookups.map((lookup) => lookup.sequence)).toEqual([0, 1])
    expect(b.evidence.lookups.map((lookup) => lookup.sequence)).toEqual([0, 1])
    expect(failed.evidence.ok).toBe(false)
    expect(rowOf(failed.evidence, "//:broken")).toMatchObject({
      runStatus: "failed",
      status: "failed",
      fresh: false,
      outputs: null,
      witness: null
    })
    expect(lookupOf(failed.evidence, "//:broken")).toMatchObject({ outcome: "miss", publication: "not_applicable" })
    // The failing attempt is recorded with the exit its process ended with.
    expect(rowOf(failed.evidence, "//:broken")!.attempts).toEqual([
      { attempt: 1, status: "failed", exitCode: 3, durationMs: expect.any(Number) }
    ])
    for (const row of a.evidence.targets) {
      expect(row.attempts).toEqual([{ attempt: 1, status: "passed_fresh", exitCode: 0, durationMs: row.durationMs }])
    }
    // One session still runs one request at a time.
    const session = Build.open({ workspace: left })
    const running = session.runWithEvidence({ targets: ["//:check"] })
    await expect(session.runWithEvidence({ targets: ["//:check"] })).rejects.toThrow("active request")
    await running
    await expect(session.runWithEvidence({ targets: ["//:check"], remote: "pool" })).rejects.toThrow(
      "Evidence is recorded where targets run"
    )
    await session.close()
  }, 180_000)
})

/** The real planner and executor, counting every read and collecting the live cache’s events. */
const execute = async (
  root: string,
  options: {
    readonly readCache?: boolean
    readonly quarantine?: PackageExec.ExecuteOptions["quarantine"]
    readonly patterns?: ReadonlyArray<string>
  } = {},
  exec: Runner.ExecutionServices["exec"] = Runner.executionServicesLive.exec
) => {
  const run = {
    index: PackageIndex.make(await PackageLoader.load(await PackageDiscovery.discover(root)), root),
    cacheDirectory: ".flows",
    verb: "auto",
    patterns: ["//:check"],
    evidence: true,
    log: () => undefined,
    ...options
  } as const
  const plan = await PackageExec.plan(run)
  const reads: Array<string> = []
  const events: Array<CacheTelemetryEvent> = []
  const summary = await Effect.runPromise(
    Runner.executeEffect(plan, run).pipe(
      Effect.provideService(Runner.ExecutionServices, {
        ...Runner.executionServicesLive,
        exec,
        cache: (cacheOptions) =>
          Effect.promise(async () => {
            const store = await openCache({
              ...cacheOptions,
              telemetry: { enabled: true, onEvent: (event) => events.push(event) }
            })
            return {
              ...store,
              get: (key, getOptions) => {
                reads.push(key)
                return store.get(key, getOptions)
              },
              put: (key, entry, putOptions) => store.put(key, entry, putOptions),
              close: () => store.close()
            }
          })
      })
    )
  )
  return { summary, reads, events }
}

const evidenceOf = (summary: Executor.Summary, cold: boolean) =>
  EvidenceLedger.attest({
    session: "probe",
    request: {},
    cold,
    summary,
    patterns: ["//:check"],
    receipt: {}
  })

describe("structured cache lookup emission at execution time", () => {
  it("records a target whose rule reuses no result as not cacheable, without reading the cache for it", async () => {
    const root = await fixture()
    const { summary, reads } = await execute(root, { patterns: ["//:hello"] })
    expect(summary.results).toMatchObject([{ label: "//:hello", status: "ran", evidence: { lookup: "not_cacheable" } }])
    expect(reads).toEqual([])
    expect(evidenceOf(summary, false).lookups).toMatchObject([{
      label: "//:hello",
      outcome: "bypassed",
      cause: { kind: "not_cacheable" },
      expectedReuse: false,
      publication: "not_applicable"
    }])
  }, 120_000)

  it("reads zero cache entries in a cold execution", async () => {
    const root = await fixture()
    expect((await execute(root)).reads.length).toBeGreaterThan(0)
    const cold = await execute(root, { readCache: false })
    expect(cold.reads).toEqual([])
    expect(cold.summary.results.every((report) => report.evidence?.lookup === "bypassed")).toBe(true)
    expect(evidenceOf(cold.summary, true).lookups.every((lookup) => lookup.cause.kind === "cold_bypass")).toBe(true)
    expect(cold.summary.cacheReads).toBe(0)
  }, 120_000)

  it("materializes a cold execution's outputs from its own run, reading no cache entry", async () => {
    const root = await fixture()
    const warm = await execute(root, { patterns: ["//:materialized"] })
    expect(warm.summary.results.map((report) => [report.label, report.status]).sort()).toEqual([
      ["//:build", "ran"],
      ["//:materialized", "ran"]
    ])
    // A warm Materialize reads what its producer stored.
    expect(warm.reads.length).toBeGreaterThan(0)
    await Fs.rm(NodePath.join(root, "dist"), { recursive: true })
    const cold = await execute(root, { readCache: false, patterns: ["//:materialized"] })
    expect(cold.reads).toEqual([])
    expect(cold.summary.cacheReads).toBe(0)
    expect(cold.summary.ok).toBe(true)
    expect(cold.summary.results.map((report) => [report.label, report.status]).sort()).toEqual([
      ["//:build", "ran"],
      ["//:materialized", "ran"]
    ])
    expect(await Fs.readFile(NodePath.join(root, "dist", "a.txt"), "utf8")).toBe("built")
    // No cold compile cache is left behind.
    const scratch = await Fs.readdir(NodePath.join(root, ".flows", "tmp")).catch(() => [])
    expect(scratch.filter((name) => name.startsWith("cold-go-cache-"))).toEqual([])
  }, 120_000)

  it("records one execution cost for a cold build and none when reusing it", async () => {
    const root = await fixture()
    const patterns = ["//:build"]
    const cold = await execute(root, { patterns, readCache: false })
    expect(cold.summary.results).toMatchObject([{ label: "//:build", status: "ran" }])
    expect(cold.reads).toEqual([])
    const target = { key: cold.summary.results[0]!.key, label: "//:build", target: "Shell.Build" }
    expect(cold.events).toMatchObject([
      { kind: "execution_recorded", ...target },
      { kind: "put", ...target }
    ])
    expect(Number.isFinite(cold.events[0]!.durationMs)).toBe(true)
    expect(cold.events[0]!.durationMs).toBeGreaterThan(0)
    const warm = await execute(root, { patterns })
    expect(warm.summary.results).toMatchObject([{ label: "//:build", key: target.key, status: "hit" }])
    expect(warm.events).toMatchObject([{ kind: "local_hit", ...target }])
  }, 120_000)

  it("keeps the cold command's result when its scratch directory has been replaced by a file", async () => {
    const root = await fixture()
    const scratch = NodePath.join(root, ".flows", "tmp")
    // A concurrent move after the command exits leaves its cache under a non-directory.
    // Even forced recursive removal now fails with ENOTDIR on POSIX.
    const exec: Runner.ExecutionServices["exec"] = (settings, payload) =>
      Runner.executionServicesLive.exec(settings, payload).pipe(Effect.tap(() =>
        Effect.promise(async () => {
          await Fs.mkdir(scratch, { recursive: true })
          await Fs.rename(scratch, NodePath.join(root, ".flows", "moved"))
          await Fs.writeFile(scratch, payload.env["GOCACHE"]!)
        })
      ))
    const { summary, reads } = await execute(root, { readCache: false, patterns: ["//:hello"] }, exec)
    expect(summary.results).toMatchObject([{ label: "//:hello", status: "ran" }])
    expect(summary.ok).toBe(true)
    expect(reads).toEqual([])
    const cache = await Fs.readFile(scratch, "utf8")
    expect(NodePath.dirname(cache)).toBe(scratch)
    expect(NodePath.basename(cache)).toMatch(/^cold-go-cache-/)
  }, 120_000)

  it("fences a quarantined key on read before cleanup, and a delayed writer cannot resurrect it", async () => {
    const root = await fixture()
    const ledger = CacheQuarantine.memoryLedger()
    const scope = { partition: "tenant-a", generation: "g1" }
    const quarantine = { ledger, scope }
    const warm = await execute(root, { quarantine })
    const poisoned = warm.summary.results.find((report) => report.label === "//:check")!.key
    const reused = await execute(root, { quarantine })
    expect(reused.summary.results.map((report) => report.status)).toEqual(["hit", "hit"])

    const cacheRoot = NodePath.join(root, ".flows", "cache")
    const order: Array<string> = []
    await CacheQuarantine.quarantine({
      ledger,
      scope,
      key: poisoned,
      reason: "false_hit_soundness_break",
      cleanup: async (key) => {
        order.push(`cleanup fenced=${String(await ledger.fenced(scope, key))}`)
        return CacheQuarantine.removeLocalEntry(cacheRoot)(key)
      }
    })
    expect(order).toEqual(["cleanup fenced=true"])

    // A delayed old writer republishes the poisoned entry straight into the store.
    const store = await openCache({ workspaceRoot: root, cacheDirectory: ".flows" })
    await store.put(poisoned, {
      key: poisoned,
      target: "ShellTest",
      label: "//:check",
      exitOk: true,
      output: { poisoned: true },
      storedAt: new Date().toISOString()
    })
    await store.close()

    const fenced = await execute(root, { quarantine })
    // The fenced key was never read from any tier; the unrelated key still was.
    expect(fenced.reads).not.toContain(poisoned)
    const check = fenced.summary.results.find((report) => report.label === "//:check")!
    expect(check).toMatchObject({ status: "ran", evidence: { lookup: "fenced" } })
    expect(fenced.summary.results.find((report) => report.label === "//:sources")!.status).toBe("hit")
    const evidence = evidenceOf(fenced.summary, false)
    expect(lookupOf(evidence, "//:check")).toMatchObject({
      outcome: "fenced",
      cause: { kind: "quarantined", fingerprint: EvidenceLedger.causeFingerprint("quarantined") },
      expectedReuse: false
    })
    // Another trust partition reads the same key as before.
    const neighbour = await execute(root, { quarantine: { ledger, scope: { ...scope, partition: "tenant-b" } } })
    expect(neighbour.reads).toContain(poisoned)
  }, 180_000)

  it("classifies a lookup the target does not reuse, an unstored result and a never-looked-up target", () => {
    const base = {
      label: "//:t",
      target: "ShellTest",
      durationMs: 1,
      key: "a".repeat(64)
    } as const
    const evidence = (lookup: Executor.TargetEvidence["lookup"], extra: Partial<Executor.TargetEvidence> = {}) => ({
      plannedKey: "a".repeat(64),
      dependencies: [],
      lookup,
      ...extra
    })
    expect(EvidenceLedger.causeOf("hit", { status: "ran" })).toEqual({
      kind: "not_reused",
      reason: "a stored result was found but not reused"
    })
    expect(EvidenceLedger.causeOf("hit", { status: "failed", notReused: "its outputs changed" })).toEqual({
      kind: "not_reused",
      reason: "its outputs changed"
    })
    expect(EvidenceLedger.causeOf("miss", { status: "ran", notReused: "a.ts changed; b.ts added" })).toEqual({
      kind: "inputs_changed",
      reason: "a.ts changed; b.ts added"
    })
    expect(EvidenceLedger.causeOf("miss", { status: "ran", notReused: "nothing confines or observes its run" }))
      .toMatchObject({ kind: "not_reused" })
    expect(EvidenceLedger.causeOf("not_cacheable", { status: "ran" })).toEqual({ kind: "not_cacheable" })
    const attested = EvidenceLedger.attest({
      session: "s",
      request: { targets: ["//:t"] },
      cold: false,
      summary: {
        verb: "ci",
        ok: true,
        results: [
          { ...base, status: "ran", notStored: "the cache could not store it", evidence: evidence("miss") },
          { ...base, label: "//:u", status: "ran", evidence: evidence("not_cacheable") },
          { ...base, label: "//:v", status: "skipped" }
        ]
      },
      patterns: ["//:t"],
      receipt: {}
    })
    expect(attested.lookups).toHaveLength(2)
    expect(attested.lookups[0]).toMatchObject({
      publication: "not_stored",
      notStoredReason: "the cache could not store it",
      notStoredFingerprint: EvidenceLedger.causeFingerprint("not_stored", "the cache could not store it")
    })
    expect(attested.lookups[1]).toMatchObject({ outcome: "bypassed", cause: { kind: "not_cacheable" } })
    expect(rowOf(attested, "//:v")).toMatchObject({ status: "skipped", outputs: null, dependencies: [] })
    const rekeyed = EvidenceLedger.attest({
      session: "s",
      request: {},
      cold: false,
      summary: {
        verb: "ci",
        ok: true,
        results: [{
          ...base,
          status: "ran",
          evidence: evidence("miss", { plannedKey: "c".repeat(64), dependencies: ["//:outside"] })
        }]
      },
      patterns: ["//:t"],
      receipt: {}
    })
    // The key the target ran under differs from the one its plan predicted.
    expect(rekeyed.lookups[0]).toMatchObject({ keyClass: "resolved_at_run", plannedKey: "c".repeat(64) })
    expect(rekeyed.targets[0]!.inputs).toBe(rekeyed.lookups[0]!.inputFingerprint)
    expect(EvidenceLedger.causeFingerprint("x", "  key aaaaaaaaaaaaaaaa1 \n changed ")).toBe(
      EvidenceLedger.causeFingerprint("x", "key bbbbbbbbbbbbbbbb2 changed")
    )
  })

  it("refuses blank keys and contradictory evidence instead of returning them", () => {
    const report = {
      label: "//:t",
      target: "ShellTest",
      status: "ran",
      durationMs: 1,
      key: "",
      evidence: { plannedKey: "", dependencies: [], lookup: "miss" }
    } as const
    const attest = (results: ReadonlyArray<Executor.TargetReport>) => () =>
      EvidenceLedger.attest({
        session: "s",
        request: {},
        cold: false,
        summary: { verb: "ci", ok: true, results },
        patterns: ["//:t"],
        receipt: {}
      })
    // The blank key fails its schema; no cross-row contradiction names it.
    expect(attest([report])).toThrow(
      new EvidenceLedger.EvidenceContradiction({
        message: "The execution's evidence contradicts itself"
      })
    )
    const keyed = { ...report, key: "a".repeat(64), evidence: { ...report.evidence, plannedKey: "a".repeat(64) } }
    expect(attest([keyed, keyed])).toThrow("The execution's evidence contradicts itself: //:t has two evidence rows")
    // A reuse with no lookup and no replayed output is never attested.
    expect(attest([{ ...keyed, status: "hit", evidence: undefined }])).toThrow(EvidenceLedger.EvidenceContradiction)
  })
})

describe("ExecutionTap", () => {
  it("digests canonical JSON and the witness a stored output carries", () => {
    expect(ExecutionTap.canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe("{\"a\":[{\"c\":3,\"d\":2}],\"b\":1}")
    expect(ExecutionTap.canonicalJson(undefined)).toBe("null")
    expect(ExecutionTap.digestOf({ b: 1, a: 2 })).toBe(ExecutionTap.digestOf({ a: 2, b: 1 }))
    expect(ExecutionTap.witnessOf({ plain: true })).toBeUndefined()
    const reads = ExecutionTap.witnessOf({ kind: "evidence", reads: [["out/a", "d1"]], result: null })
    expect(reads).toMatch(hex)
    expect(ExecutionTap.witnessOf({ kind: "evidence", reads: [["out/a", "d2"]], result: null })).not.toBe(reads)
    const observed = {
      kind: "observed",
      format: ObservedReads.format,
      records: [{ digest: "e".repeat(64), paths: 1, bytes: 10 }],
      recorder: "strace",
      sealed: true
    }
    const witness = ExecutionTap.witnessOf(observed)
    expect(witness).toMatch(hex)
    expect(ExecutionTap.witnessOf({ ...observed, recorder: "smthrs-observe:x" })).not.toBe(witness)
    expect(ExecutionTap.witnessOf({ ...observed, sealed: undefined })).toBeUndefined()
  })

  it("takes a reuse's digests from its hit, a fresh run's from its store, and none otherwise", () => {
    const tap = ExecutionTap.make()
    const planned = { keyPreview: "p", dependencies: ["//:d"], cacheable: true }
    const report = (status: Executor.TargetReport["status"]) => ({ label: "//:a", key: "k", status, durationMs: 5 })
    const ran = [{ attempt: 1, status: "passed_fresh", exitCode: 0, durationMs: 5 }]
    expect(tap.of(report("ran"), planned)).toEqual({
      plannedKey: "p",
      dependencies: ["//:d"],
      lookup: "none",
      attempts: ran
    })
    tap.lookedUp("//:a", "hit", "k", { value: 1 })
    expect(tap.of(report("hit"), planned)).toMatchObject({
      lookup: "hit",
      outputDigest: ExecutionTap.digestOf({ value: 1 })
    })
    // A hit the target refused leaves no replayed output for its fresh run.
    expect(tap.of(report("ran"), planned)).not.toHaveProperty("outputDigest")
    tap.lookedUp("//:a", "miss", "k")
    expect(tap.of(report("hit"), planned)).not.toHaveProperty("outputDigest")
    tap.stored("//:a", "k", { kind: "evidence", reads: [], result: 2 })
    expect(tap.of(report("ran"), planned)).toMatchObject({ lookup: "miss", witnessDigest: expect.stringMatching(hex) })
    expect(tap.of(report("failed"), planned)).toEqual({
      plannedKey: "p",
      dependencies: ["//:d"],
      lookup: "miss",
      attempts: [{ attempt: 1, status: "failed", exitCode: null, durationMs: 5 }]
    })
    // The plan's word on cacheability wins over any lookup, and a target the plan never named predicted its own key.
    expect(tap.of(report("ran"), { ...planned, cacheable: false })).toMatchObject({ lookup: "not_cacheable" })
    expect(tap.of({ label: "//:other", key: "k", status: "skipped", durationMs: 0 }, undefined)).toEqual({
      plannedKey: "k",
      dependencies: [],
      lookup: "none",
      attempts: [{ attempt: 1, status: "skipped", exitCode: null, durationMs: 0 }]
    })
  })

  it("records the key the cache was actually asked under, and a fenced publication as unstored", () => {
    const tap = ExecutionTap.make()
    const planned = { keyPreview: "p", dependencies: [], cacheable: true }
    // An observed target looks up and stores under its observed key, not its planned preview.
    tap.lookedUp("//:o", "miss", "observed")
    expect(tap.of({ label: "//:o", key: "p", status: "failed", durationMs: 1 }, planned)).toMatchObject({
      key: "observed"
    })
    tap.stored("//:o", "observed", { kind: "evidence", reads: [], result: 1 })
    expect(tap.of({ label: "//:o", key: "p", status: "ran", durationMs: 1 }, planned)).toMatchObject({
      key: "observed",
      outputDigest: expect.stringMatching(hex)
    })
    // The same key as the report's is not repeated.
    tap.lookedUp("//:p", "miss", "p")
    expect(tap.of({ label: "//:p", key: "p", status: "ran", durationMs: 1 }, planned)).not.toHaveProperty("key")
    // A publication the quarantine refused stored nothing.
    tap.lookedUp("//:f", "miss", "f")
    tap.stored("//:f", "f", { value: 1 })
    tap.publicationFenced("//:f", "f")
    const fenced = tap.of({ label: "//:f", key: "f", status: "ran", durationMs: 1 }, planned)
    expect(fenced).toMatchObject({ publicationFenced: true })
    expect(fenced).not.toHaveProperty("outputDigest")
    // Only a fresh run publishes.
    expect(tap.of({ label: "//:f", key: "f", status: "failed", durationMs: 1 }, planned)).not.toHaveProperty(
      "publicationFenced"
    )
    tap.stored("//:f", "f", { value: 2 })
    expect(tap.of({ label: "//:f", key: "f", status: "ran", durationMs: 1 }, planned)).not.toHaveProperty(
      "publicationFenced"
    )
  })
})

describe("ExecutionTap attempts", () => {
  const planned = { keyPreview: "p", dependencies: [], cacheable: true }

  it("records a discarded failed attempt before the run the target settled with", () => {
    const tap = ExecutionTap.make()
    tap.discarded("//:a", { status: "failed", exitCode: 3, durationMs: 4 })
    expect(tap.of({ label: "//:a", key: "k", status: "ran", durationMs: 10 }, planned).attempts).toEqual([
      { attempt: 1, status: "failed", exitCode: 3, durationMs: 4 },
      { attempt: 2, status: "passed_fresh", exitCode: 0, durationMs: 6 }
    ])
    // A target never charges a negative time to its settling attempt.
    tap.discarded("//:b", { status: "cancelled", exitCode: null, durationMs: 9 })
    expect(tap.of({ label: "//:b", key: "k", status: "cancelled", durationMs: 2 }, planned).attempts).toEqual([
      { attempt: 1, status: "cancelled", exitCode: null, durationMs: 9 },
      { attempt: 2, status: "cancelled", exitCode: null, durationMs: 0 }
    ])
  })

  it("takes a failure's exit from the process it ran, and none from a reuse", () => {
    const tap = ExecutionTap.make()
    tap.exited("//:a", 7)
    tap.exited("//:a", null)
    expect(tap.of({ label: "//:a", key: "k", status: "failed", durationMs: 1 }, planned).attempts).toEqual([
      { attempt: 1, status: "failed", exitCode: 7, durationMs: 1 }
    ])
    expect(tap.of({ label: "//:a", key: "k", status: "hit", durationMs: 1 }, planned).attempts).toEqual([
      { attempt: 1, status: "reused", exitCode: null, durationMs: 1 }
    ])
    expect(ExecutionTap.exitCodeOf({ _tag: "smithers-build/ExecError", exitCode: 2 })).toBe(2)
    for (const none of [{ exitCode: 0 }, { exitCode: 1.5 }, { exitCode: "1" }, {}, null, "exit 1", 1]) {
      expect(ExecutionTap.exitCodeOf(none)).toBeNull()
    }
  })
})

describe("EvidenceLedger keys and contradictions", () => {
  const planned = "a".repeat(64)
  const observed = "b".repeat(64)
  const dependent = "c".repeat(64)
  const attest = (
    results: ReadonlyArray<Executor.TargetReport>,
    options: { readonly cold?: boolean; readonly cacheReads?: number } = {}
  ) =>
    EvidenceLedger.attest({
      session: "s",
      request: {},
      cold: options.cold ?? false,
      summary: {
        verb: "ci",
        ok: true,
        results,
        ...(options.cacheReads === undefined ? {} : { cacheReads: options.cacheReads })
      },
      patterns: ["//:t"],
      receipt: {}
    })

  it("records an observed target's observed key, never its planned preview, in the row and the lookup", () => {
    const evidence = attest([
      {
        label: "//:t",
        target: "ShellTest",
        status: "ran",
        durationMs: 1,
        key: planned,
        evidence: { plannedKey: planned, key: observed, dependencies: [], lookup: "miss", outputDigest: dependent }
      },
      {
        label: "//:u",
        target: "ShellTest",
        status: "ran",
        durationMs: 1,
        key: dependent,
        evidence: { plannedKey: dependent, dependencies: ["//:t"], lookup: "miss", outputDigest: dependent }
      }
    ])
    expect(rowOf(evidence, "//:t")).toMatchObject({ key: observed, plannedKey: planned })
    expect(lookupOf(evidence, "//:t")).toMatchObject({
      key: observed,
      plannedKey: planned,
      keyClass: "resolved_at_run",
      publication: "stored"
    })
    // A dependant's effective inputs name the observed key it waited for.
    const viaPreview = attest([{
      label: "//:u",
      target: "ShellTest",
      status: "ran",
      durationMs: 1,
      key: dependent,
      evidence: { plannedKey: dependent, dependencies: ["//:t"], lookup: "miss", outputDigest: dependent }
    }, {
      label: "//:t",
      target: "ShellTest",
      status: "ran",
      durationMs: 1,
      key: planned,
      evidence: { plannedKey: planned, dependencies: [], lookup: "miss", outputDigest: dependent }
    }])
    expect(rowOf(evidence, "//:u")!.inputs).not.toBe(rowOf(viaPreview, "//:u")!.inputs)
  })

  it("refuses a cold claim the counted reads contradict, and accepts a counted zero", () => {
    const bypassed: Executor.TargetReport = {
      label: "//:t",
      target: "ShellTest",
      status: "ran",
      durationMs: 1,
      key: planned,
      evidence: { plannedKey: planned, dependencies: [], lookup: "bypassed", outputDigest: planned }
    }
    expect(attest([bypassed], { cold: true, cacheReads: 0 })).toMatchObject({ cold: true, cacheReads: 0 })
    expect(() => attest([bypassed], { cold: true, cacheReads: 1 })).toThrow(
      "The execution's evidence contradicts itself: a cold execution read the cache 1 time"
    )
    expect(() => attest([bypassed], { cold: true, cacheReads: 3 })).toThrow("read the cache 3 times")
    // Only a cold execution bypasses for being cold.
    expect(() => attest([bypassed])).toThrow("//:t bypassed the cache for a cold execution that is not cold")
  })

  it("carries each recorded attempt into its row, and refuses attempts its status contradicts", () => {
    const report = (attempts: ReadonlyArray<unknown>): Executor.TargetReport => {
      const evidence = { plannedKey: planned, dependencies: [], lookup: "miss" as const, outputDigest: planned }
      return {
        label: "//:t",
        target: "ShellTest",
        status: "ran",
        durationMs: 9,
        key: planned,
        evidence: Object.assign(evidence, { attempts })
      }
    }
    const flaky = [
      { attempt: 1, status: "failed", exitCode: 1, durationMs: 4 },
      { attempt: 2, status: "passed_fresh", exitCode: 0, durationMs: 5 }
    ]
    expect(attest([report(flaky)]).targets[0]!.attempts).toEqual(flaky)
    expect(() => attest([report([{ attempt: 1, status: "failed", exitCode: 1, durationMs: 9 }])])).toThrow(
      "The execution's evidence contradicts itself"
    )
    expect(() => attest([report([])])).toThrow("The execution's evidence contradicts itself")
    // Evidence recorded without a tap carries no attempts.
    expect(attest([{ ...report([]), evidence: undefined }]).targets[0]).not.toHaveProperty("attempts")
  })

  it("refuses a stored publication without its output", () => {
    const decode = Schema.decodeUnknownSync(ExecutionEvidence.ExecutionEvidence)
    const stored = attest([{
      label: "//:t",
      target: "ShellTest",
      status: "ran",
      durationMs: 1,
      key: planned,
      evidence: { plannedKey: planned, dependencies: [], lookup: "miss", outputDigest: planned }
    }])
    expect(() => decode({ ...stored, targets: [{ ...stored.targets[0]!, outputs: null }] })).toThrow()
    expect(ExecutionEvidence.evidenceProblem({ ...stored, targets: [{ ...stored.targets[0]!, outputs: null }] })).toBe(
      "//:t was stored without the output it stored"
    )
    // A fenced publication carries its reason and fingerprint like an unstored one.
    const lookup = stored.lookups[0]!
    expect(ExecutionEvidence.emissionProblem({ ...lookup, publication: "fenced" })).toBe(
      "a not_stored or fenced publication carries its reason and fingerprint"
    )
    expect(
      ExecutionEvidence.emissionProblem({
        ...lookup,
        publication: "fenced",
        notStoredReason: "a quarantine fenced its key",
        notStoredFingerprint: planned
      })
    ).toBeUndefined()
  })
})
