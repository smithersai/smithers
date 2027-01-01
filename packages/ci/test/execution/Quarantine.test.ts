import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Fs from "node:fs"
import * as Path from "node:path"
import {
  loadBuildEngine,
  lookupRecords,
  materializeBundle,
  type Quarantine,
  type QuarantineLedger,
  runSynthesized
} from "../../src/adapters/Build.ts"
import {
  type CacheAgent,
  fileGenerations,
  type Ledger,
  makeCacheAuthority,
  readScope
} from "../../src/adapters/Cache.ts"
import { makeRefAuthority } from "../../src/adapters/RefAuthority.ts"
import { loadLedger } from "../../src/api/LocalRuntime.ts"
import { canonicalDigest, type Graph, type ProofRecord, type State, trustScopeOf } from "../../src/chain/index.ts"
import * as CacheFlow from "../../src/execution/CacheFlow.ts"
import * as DeriveFlow from "../../src/execution/DeriveFlow.ts"
import { commitStep } from "../../src/execution/Line.ts"
import * as RepairFlow from "../../src/execution/RepairFlow.ts"
import { CacheAuthority, CacheAuthorityError, Journal, ManagedRefs } from "../../src/ports/index.ts"
import { commitAt, HOST, unit, type World } from "../chain/harness.ts"
import { engine, lineageFor, lineInit, observation, ports, runner, store, temp, withFlows } from "./host.ts"

const init = lineInit("quarantine")
const lineage = lineageFor(init)
const world: World = { units: () => [unit("app", ["lib"]), unit("lib")] }
const commits = Array.from({ length: 3 }, (_, i) => commitAt(i))
const engineDir = Path.resolve(import.meta.dirname, "../../../smithers/build/build-cli")

const graph: Graph = {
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
  declarations: [["lib", "true"], ["app", "cat input.txt"]]
}

const noAgent: CacheAgent = {
  proposeFix: () => Effect.fail(new CacheAuthorityError({ reason: "unavailable", key: "agent" })),
  judge: () => Effect.fail(new CacheAuthorityError({ reason: "unavailable", key: "agent" }))
}

/** A line of three accepted commits, its host state directory and the real quarantine ledger of Smithers build. */
const hostLine = Effect.gen(function*() {
  const root = temp("quarantine")
  const db = store(Path.join(root, "l1"))
  yield* Effect.forEach(
    commits,
    (commit) =>
      DeriveFlow.deriveCommit(init, commit).pipe(
        Effect.provide(ports(db, { observation: observation(world, () => commits) }))
      ),
    { discard: true }
  )
  const ledger = yield* loadLedger(engineDir, Path.join(root, "quarantine"))
  const generations = fileGenerations(Path.join(root, "quarantine", "generations"), "local-")
  const state = (yield* db.journal.load(lineage))!
  const partition = trustScopeOf(state)
  const quarantine: Quarantine = { ledger, scope: () => readScope(generations, partition) }
  const checkout = Path.join(root, "checkout")
  Fs.mkdirSync(checkout, { recursive: true })
  Fs.writeFileSync(Path.join(checkout, "input.txt"), "ok\n")
  return { root, db, ledger, generations, partition, quarantine, checkout }
})

type Host = Effect.Success<typeof hostLine>

/** One real synthesized run of the line's bundle against the checkout, fenced by the host's quarantine. */
const build = (host: Host) =>
  Effect.gen(function*() {
    const built = yield* loadBuildEngine(engineDir)
    const bundle = yield* materializeBundle(graph, {
      hostStateDir: Path.join(host.root, "state"),
      tenant: init.tenant,
      repo: init.repo
    })
    return yield* runSynthesized(built, {
      checkout: host.checkout,
      bundle,
      targets: ["//:app"],
      cache: true,
      environment: { PATH: String(process.env["PATH"]), HOME: host.root },
      quarantine: host.quarantine
    })
  })

const authorityOf = (host: Host, ledgers: ReadonlyArray<Ledger>) =>
  makeCacheAuthority({
    issuer: HOST,
    generations: host.generations,
    ledgers,
    cleanups: [],
    agent: noAgent,
    shadowOf: () => Effect.die("unused")
  })

const cacheFlows = (host: Host, ledgers: ReadonlyArray<Ledger>) =>
  CacheFlow.layer.pipe(Layer.provideMerge(Layer.mergeAll(
    engine,
    Layer.succeed(Journal, host.db.journal),
    Layer.succeed(CacheAuthority, authorityOf(host, ledgers))
  )))

/**
 * Seed the line's truth with a proof that stored `app` under `key` with other outputs than the cache now replays,
 * and answer the records of `evidence` at the line's second commit.
 */
const contradicted = (host: Host, evidence: Effect.Success<ReturnType<typeof build>>) =>
  Effect.gen(function*() {
    const state: State = (yield* host.db.journal.load(lineage))!
    const app = evidence.targets.find((target) => target.label.endsWith(":app"))!
    const proof: ProofRecord = {
      id: canonicalDigest(["seeded", app.key]),
      oid: commits[1]!.oid,
      epoch: state.epoch,
      trust: state.trust,
      basis: canonicalDigest("basis"),
      sources: [],
      keys: [app.key],
      proved: [{ unit: "app", inputs: app.inputs, key: app.key, outputs: canonicalDigest("stored-outputs") }]
    }
    yield* commitStep(state, { state: { ...state, proofs: [...state.proofs, proof] }, requests: [], facts: ["seeded"] })
      .pipe(Effect.provideService(Journal, host.db.journal))
    const entry = state.spine[1]!
    const records = lookupRecords(evidence, {
      lineage,
      epoch: state.epoch,
      oid: entry.oid,
      decisionId: entry.decision,
      obligationOf: (id) => `o-${id}`
    })
    return { proof, app, records }
  })

describe("cache quarantine from the build evidence to the next generation", () => {
  it.effect("a hit contradicting the line's truth quarantines its key and generation, and the next run misses", () =>
    Effect.gen(function*() {
      const host = yield* hostLine
      const first = yield* build(host)
      expect(first.generation).toBe("local-1")
      expect(first.lookups.map((lookup) => lookup.outcome)).toEqual(["miss", "miss"])
      const second = yield* build(host)
      expect(second.lookups.map((lookup) => lookup.outcome)).toEqual(["hit", "hit"])
      const { app, proof, records } = yield* contradicted(host, second)
      // Every record keeps what ties it to the truth: the key, the replayed outputs and the generation it read.
      const appRecord = records.find((record) => record.target === "app")!
      expect(appRecord).toMatchObject({
        actualOutcome: "hit",
        key: app.key,
        outputs: app.outputs,
        generation: "local-1",
        publication: "not_applicable",
        cause: { kind: "expected_hit" }
      })
      expect(appRecord.signal).toBeUndefined()
      const flows = cacheFlows(host, [host.ledger])
      const refused: Array<string> = []
      for (const lookup of records) {
        const recorded = yield* Effect.result(
          withFlows(flows, CacheFlow.CacheFlow.execute({ lineage, issuer: HOST, lookup }))
        )
        if (recorded._tag === "Failure") refused.push(String(recorded.failure))
      }
      // The measurement resting on the contradicted hit is refused once its quarantine is applied.
      expect(refused).toHaveLength(1)
      expect(refused[0]).toContain("port:quarantined_read:1")
      const after = (yield* host.db.journal.load(lineage))!
      expect(after.cache.catastrophic).toBe(1)
      expect(after.cache.quarantined).toEqual([app.key])
      expect(after.revoked).toContain(proof.id)
      expect((yield* host.db.journal.outbox(lineage)).map((r) => r.demand.kind)).not.toContain("quarantineCache")
      const generation = yield* Effect.promise(() => host.generations.current(host.partition))
      expect([generation.number, generation.name]).toEqual([2, "local-2"])
      // A replay of the acknowledged quarantine opens no further generation.
      const request = { kind: "quarantineCache" as const, keys: [app.key], trustScope: host.partition }
      yield* authorityOf(host, [host.ledger]).quarantine(generation.openedBy!, request)
      expect((yield* Effect.promise(() => host.generations.current(host.partition))).number).toBe(2)
      // The next run reads under the new generation: nothing the fenced generation published answers it.
      const third = yield* build(host)
      expect(third.generation).toBe("local-2")
      expect(third.lookups.map((lookup) => lookup.outcome)).toEqual(["fenced", "fenced"])
      expect(third.targets.map((target) => target.status)).toEqual(["passed_fresh", "passed_fresh"])
      // An honest rebuild republishes under the new generation; the quarantined key stays fenced.
      const fourth = yield* build(host)
      expect(fourth.lookups.map((lookup) => [lookup.label, lookup.outcome])).toEqual([["//:lib", "hit"], [
        "//:app",
        "fenced"
      ]])
    }))

  it.effect(
    "a quarantine that cannot be applied blocks the measurement and the repair until it is",
    () =>
      Effect.gen(function*() {
        const host = yield* hostLine
        yield* build(host)
        const { app, records } = yield* contradicted(host, yield* build(host))
        const down: QuarantineLedger = {
          ...host.ledger,
          quarantineGeneration: () => Promise.reject(new Error("coordinator down"))
        }
        const appRecord = records.find((record) => record.target === "app")!
        const failed = yield* Effect.flip(
          withFlows(cacheFlows(host, [down]), CacheFlow.CacheFlow.execute({ lineage, issuer: HOST, lookup: appRecord }))
        )
        expect(String(failed)).toContain("port:quarantine_pending:1")
        const pending = yield* host.db.journal.outbox(lineage)
        expect(pending.map((r) => r.demand.kind)).toContain("quarantineCache")
        const steps = host.db.db.prepare("SELECT facts FROM l1_step ORDER BY seq DESC LIMIT 1").get()!
        expect(String(steps["facts"])).toContain("quarantine_pending:unavailable")
        // The key was fenced where the ledger held, but the generation never advanced.
        expect(
          yield* Effect.promise(() => host.ledger.fenced({ partition: host.partition, generation: "local-1" }, app.key))
        )
          .toBe(true)
        expect((yield* Effect.promise(() => host.generations.current(host.partition))).number).toBe(1)
        const refs = makeRefAuthority({
          db: host.db.db,
          gitDir: Path.join(host.root, "git"),
          lineage,
          owner: HOST,
          scratch: Path.join(host.root, "scratch"),
          orderOf: () => undefined
        })
        const repairWith = (authority: Layer.Layer<never> | Layer.Layer<CacheAuthority>) =>
          RepairFlow.repair(init, { issuer: HOST }).pipe(
            Effect.provide(Layer.mergeAll(
              ports(host.db, {
                observation: observation(world, () => commits),
                runner: runner(host.db, lineage, () => null)
              }),
              Layer.succeed(ManagedRefs, refs),
              authority
            ))
          )
        // Without a cache authority, or with one whose ledger is still down, no repair step runs.
        for (const authority of [Layer.empty, Layer.succeed(CacheAuthority, authorityOf(host, [down]))]) {
          const blocked = yield* Effect.flip(repairWith(authority))
          expect([blocked.reason, blocked.detail]).toEqual(["port", "quarantine_pending:1"])
        }
        expect(
          yield* CacheFlow.requireQuarantined(lineage).pipe(
            Effect.provideService(Journal, host.db.journal),
            Effect.flip
          )
        ).toMatchObject({ detail: "quarantine_pending:1" })
        // Once the ledger is back, the gate applies the quarantine and the repair proceeds under the next generation.
        const repaired = yield* repairWith(Layer.succeed(CacheAuthority, authorityOf(host, [host.ledger])))
        expect(repaired.steps).toBeGreaterThan(0)
        expect((yield* host.db.journal.outbox(lineage)).map((r) => r.demand.kind)).not.toContain("quarantineCache")
        expect((yield* Effect.promise(() => host.generations.current(host.partition))).name).toBe("local-2")
        yield* CacheFlow.requireQuarantined(lineage).pipe(Effect.provideService(Journal, host.db.journal))
      }),
    60_000
  )
})
