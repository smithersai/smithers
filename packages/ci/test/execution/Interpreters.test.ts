import { describe, expect, it } from "@effect/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"
import * as Path from "node:path"
import { makeRefAuthority, refsOf } from "../../src/adapters/RefAuthority.ts"
import { answer, type Commit } from "../../src/chain/index.ts"
import * as DeriveFlow from "../../src/execution/DeriveFlow.ts"
import * as Line from "../../src/execution/Line.ts"
import * as RepairFlow from "../../src/execution/RepairFlow.ts"
import * as VerifyFlow from "../../src/execution/VerifyFlow.ts"
import {
  Journal,
  JournalError,
  ManagedRefs,
  ManagedRefsError,
  type ManagedRefsShape,
  Observation,
  ObservationError,
  type ObservationShape,
  RunnerError,
  type RunnerShape
} from "../../src/ports/index.ts"
import { commitAt, HOST, simpleWorld } from "../chain/harness.ts"
import {
  engine,
  gitIn,
  lineageFor,
  lineInit,
  observation,
  ports,
  repository,
  runner,
  store,
  temp,
  withFlows
} from "./host.ts"

const world = simpleWorld(3)
const commits = Array.from({ length: 8 }, (_, i) => commitAt(i))
const init = lineInit()
const lineage = lineageFor(init)

/** An observation port that cannot read any tree. */
const blind = (): ObservationShape => ({
  ...observation(world, () => commits),
  inspect: (key) => Effect.fail(new ObservationError({ reason: "unsupported", key }))
})

const deriveAll = (db: ReturnType<typeof store>, list: ReadonlyArray<Commit>) =>
  Effect.forEach(list, (commit) => DeriveFlow.deriveCommit(init, commit)).pipe(
    Effect.provide(ports(db, { observation: observation(world, () => commits) }))
  )

describe("DeriveFlow", () => {
  it.effect("derives commits once, refuses duplicates and stale replies, and stores each refusal unchanged", () =>
    Effect.gen(function*() {
      const db = store()
      const derived = yield* deriveAll(db, commits.slice(0, 3))
      expect(derived.map((d) => d.tag)).toEqual(["accepted", "accepted", "accepted"])
      expect(derived[2]!.verdict!.oid).toBe("c2")
      const before = yield* db.journal.load(lineage)
      const again = yield* deriveAll(db, [commits[2]!])
      expect(again[0]).toEqual({ tag: "refused", reason: "duplicate_commit", verdict: null })
      const stale = yield* DeriveFlow.deriveCommit(init, commits[3]!).pipe(
        Effect.provide(ports(db, {
          observation: observation(world, () => commits, (reply) => ({ ...reply, key: "0".repeat(64) }))
        }))
      )
      expect(stale).toEqual({ tag: "refused", reason: "wrong_key", verdict: null })
      const untrusted = yield* DeriveFlow.deriveCommit(init, commits[3]!).pipe(
        Effect.provide(
          ports(db, { observation: observation(world, () => commits, (reply) => ({ ...reply, issuer: "x" })) })
        )
      )
      expect(untrusted.reason).toBe("untrusted_issuer")
      expect(yield* db.journal.load(lineage)).toEqual(before)
      const facts = db.db.prepare("SELECT facts FROM l1_step WHERE lineage = ? ORDER BY seq").all(lineage)
        .map((row) => String(row["facts"]))
      expect(facts.filter((fact) => fact.includes("refused:"))).toHaveLength(3)
    }))

  it.effect("surfaces port and journal failures as line failures", () =>
    Effect.gen(function*() {
      const db = store()
      const failing = blind()
      const lost = yield* Effect.flip(
        DeriveFlow.deriveCommit(init, commits[0]!).pipe(
          Effect.provide(ports(db, { observation: failing }))
        )
      )
      expect(lost).toMatchObject({ reason: "port", detail: "observation:unsupported" })
      const broken = Layer.succeed(Journal, {
        ...db.journal,
        load: () => Effect.fail(new JournalError({ reason: "corrupt", lineage }))
      })
      const corrupt = yield* Effect.flip(
        DeriveFlow.deriveCommit(init, commits[0]!).pipe(
          Effect.provide(Layer.mergeAll(broken, Layer.succeed(Observation, failing)))
        )
      )
      expect(corrupt).toMatchObject({ reason: "port", detail: "journal:corrupt" })
      expect(Line.fromJournal(new JournalError({ reason: "conflict", lineage })).reason).toBe("conflict")
      expect(DeriveFlow.errorText(corrupt)).toBe("port:journal:corrupt")
      const unknown = yield* Effect.flip(Line.loadLine("nothing").pipe(Effect.provide(ports(db, {}))))
      expect(unknown.reason).toBe("unknown_line")
    }))

  it.effect("runs as a durable flow whose recorded answer replays", () =>
    Effect.gen(function*() {
      const db = store()
      const flows = DeriveFlow.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(engine, ports(db, { observation: observation(world, () => commits) })))
      )
      const [first, replayed] = yield* withFlows(
        flows,
        Effect.all([
          DeriveFlow.DeriveFlow.execute({ line: init, commit: commits[0]! }),
          DeriveFlow.DeriveFlow.execute({ line: init, commit: commits[0]! })
        ])
      )
      expect(first.tag).toBe("accepted")
      expect(replayed).toEqual(first)
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM l1_step").get()).toEqual({ n: 1 })
      const failed = DeriveFlow.layer.pipe(Layer.provideMerge(Layer.mergeAll(
        engine,
        ports(db, {
          observation: blind()
        })
      )))
      const refused = yield* Effect.flip(
        withFlows(failed, DeriveFlow.DeriveFlow.execute({ line: init, commit: commits[1]! }))
      )
      expect(String(refused)).toContain("observation:unsupported")
    }))
})

describe("VerifyFlow", () => {
  it.effect("promotes the safe head and leapfrogs to the latest tip, measuring no intermediate tip", () =>
    Effect.gen(function*() {
      const db = store()
      const run = runner(db, lineage, () => null)
      let measured = 0
      const counting: RunnerShape = { ...run, measure: (key, demand) => (measured++, run.measure(key, demand)) }
      const layer = ports(db, { observation: observation(world, () => commits), runner: counting })
      yield* deriveAll(db, commits.slice(0, 2))
      const first = yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layer))
      expect(first.map((r) => [r.outcome, r.oid, r.complete])).toEqual([["verified", "c1", true]])
      yield* deriveAll(db, commits.slice(2, 6))
      const second = yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layer))
      expect(second.map((r) => r.oid)).toEqual(["c5"])
      expect(measured).toBe(2)
      expect((yield* db.journal.load(lineage))!.safeHead!.oid).toBe("c5")
      expect(yield* VerifyFlow.verifyOnce(lineage).pipe(Effect.provide(layer))).toEqual({
        outcome: "idle",
        oid: null,
        complete: false,
        facts: []
      })
      expect(yield* db.journal.outbox(lineage)).toEqual([])
    }))

  it.effect("diverges on an attested red proof, and reports stale and denied answers without promoting", () =>
    Effect.gen(function*() {
      const db = store()
      yield* deriveAll(db, commits.slice(0, 1))
      yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(ports(db, { runner: runner(db, lineage, () => null) })))
      yield* deriveAll(db, commits.slice(1, 3))
      const stale: RunnerShape = {
        ...runner(db, lineage, () => null),
        measure: (key, demand) =>
          Effect.map(
            runner(db, lineage, () => null).measure(key, demand),
            (reply) => ({ ...reply, key: "f".repeat(64) })
          )
      }
      const staleRun = yield* VerifyFlow.verifyOnce(lineage).pipe(Effect.provide(ports(db, { runner: stale })))
      expect(staleRun.outcome).toBe("stale")
      const denied: RunnerShape = {
        ...runner(db, lineage, () => null),
        measure: (key, demand) =>
          Effect.map(runner(db, lineage, () => null).measure(key, demand), (reply) =>
            answer(key, reply.subject, HOST, {
              ...(reply.payload as object),
              fresh: true,
              processExit: 1
            }))
      }
      const deniedRun = yield* VerifyFlow.verifyOnce(lineage).pipe(Effect.provide(ports(db, { runner: denied })))
      expect(deniedRun.outcome).toBe("denied")
      expect(deniedRun.complete).toBe(false)
      const red = runner(db, lineage, (applied) => applied.has("c2") ? "boom" : null)
      const redRun = yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(ports(db, { runner: red })))
      expect(redRun.map((r) => r.outcome)).toEqual(["diverged"])
      expect((yield* db.journal.load(lineage))!.incident!.trigger).toBe("failure")
      const lost: RunnerShape = { ...red, measure: (key) => Effect.fail(new RunnerError({ reason: "lost", key })) }
      const none = yield* VerifyFlow.verifyOnce(lineage).pipe(Effect.provide(ports(db, { runner: lost })))
      expect(none.outcome).toBe("idle")
    }))

  it.effect("keeps one verifier per line: a kick during a run is folded into the running verifier", () =>
    Effect.gen(function*() {
      const db = store()
      yield* deriveAll(db, commits.slice(0, 2))
      const gate = yield* Deferred.make<void>()
      const run = runner(db, lineage, () => null)
      let calls = 0
      const slow: RunnerShape = {
        ...run,
        measure: (key, demand) =>
          Effect.gen(function*() {
            calls++
            if (calls === 1) yield* Deferred.await(gate)
            return yield* run.measure(key, demand)
          })
      }
      const layer = ports(db, { observation: observation(world, () => commits), runner: slow })
      const verifier = VerifyFlow.makeVerifier()
      const first = yield* Effect.forkChild(verifier.kick(lineage).pipe(Effect.provide(layer)))
      yield* Effect.yieldNow
      expect(verifier.active(lineage)).toBe(true)
      yield* deriveAll(db, commits.slice(2, 4))
      expect(yield* verifier.kick(lineage).pipe(Effect.provide(layer))).toEqual([])
      yield* Deferred.succeed(gate, undefined)
      const runs = yield* Fiber.join(first)
      expect(runs.map((r) => r.oid)).toEqual(["c1", "c3"])
      expect(verifier.active(lineage)).toBe(false)
      const failing = VerifyFlow.makeVerifier()
      const error = yield* Effect.flip(failing.kick("missing").pipe(Effect.provide(layer)))
      expect(error.reason).toBe("unknown_line")
      expect(failing.active("missing")).toBe(false)
    }))

  it.effect("runs as a durable flow", () =>
    Effect.gen(function*() {
      const db = store()
      yield* deriveAll(db, commits.slice(0, 1))
      const flows = VerifyFlow.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(engine, ports(db, { runner: runner(db, lineage, () => null) })))
      )
      const runs = yield* withFlows(flows, VerifyFlow.VerifyFlow.execute({ lineage, run: 1 }))
      expect(runs.map((r) => r.outcome)).toEqual(["verified"])
      const missing = yield* Effect.flip(withFlows(flows, VerifyFlow.VerifyFlow.execute({ lineage: "none", run: 1 })))
      expect(String(missing)).toContain("unknown_line")
    }))
})

/** A line over a real repository whose managed ref follows the accepted commits. */
const gitLine = (count: number, fileOf?: (i: number) => string, accepted = count) =>
  Effect.gen(function*() {
    const root = temp("repair")
    const repo = Path.join(root, "repo")
    const real = repository(repo, count, fileOf)
    const gitDir = Path.join(repo, ".git")
    const db = store(Path.join(root, "state"))
    const orders = new Map(real.map((commit) => [commit.oid, commit.order]))
    const authority = makeRefAuthority({
      db: db.db,
      gitDir,
      lineage,
      owner: "host-1",
      scratch: Path.join(root, "scratch"),
      orderOf: (oid) => orders.get(oid)
    })
    const fault = (applied: ReadonlySet<string>) => applied.has(real[2]!.oid) ? "fp" : null
    const layerOf = (refs: ManagedRefsShape, probe?: RunnerShape["probe"]) => {
      const run = runner(db, lineage, fault)
      return Layer.mergeAll(
        ports(db, {
          observation: observation(world, () => real),
          runner: probe === undefined ? run : { ...run, probe }
        }),
        Layer.succeed(ManagedRefs, refs)
      )
    }
    // The host moves the managed ref to each commit the line accepts.
    const accept = (commit: Commit) =>
      Effect.gen(function*() {
        const before = (yield* db.journal.load(lineage))?.unsafeHead ?? null
        const derived = yield* DeriveFlow.deriveCommit(init, commit).pipe(Effect.provide(layerOf(authority)))
        const after = (yield* db.journal.load(lineage))!.unsafeHead
        if (after !== before) yield* authority.advance(before, after!)
        return derived
      })
    // The first commit is proved before the rest arrive: a failure is bisected from a safe anchor.
    yield* accept(real[0]!)
    yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layerOf(authority)))
    for (const commit of real.slice(1, accepted)) yield* accept(commit)
    return { root, repo, real, gitDir, db, authority, layerOf, accept }
  })

const managedOf = (gitDir: string) => gitIn(gitDir, "--git-dir", gitDir, "rev-parse", refsOf(lineage).managed)

const failingRefs = (
  authority: ManagedRefsShape,
  kind: "acquire" | "replace" | "release",
  reason: ManagedRefsError["reason"]
): ManagedRefsShape => ({
  ...authority,
  [kind]: () => Effect.fail(new ManagedRefsError({ reason, intent: "injected" }))
})

describe("RepairFlow", () => {
  it.effect("bisects without the lock, drops the blamed commit in one fenced transaction and derives the held", () =>
    Effect.gen(function*() {
      const { accept, authority, db, gitDir, layerOf, real } = yield* gitLine(8, undefined, 6)
      const layer = layerOf(authority)
      const diverged = yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layer))
      expect(diverged.map((r) => r.outcome)).toEqual(["diverged"])
      expect(managedOf(gitDir)).toBe(real[5]!.oid)
      // The first arrival after the captured tip is accepted; every later one is held until the incident ends.
      expect((yield* accept(real[6]!)).tag).toBe("accepted")
      expect((yield* accept(real[7]!)).verdict!.needs).toEqual(["held"])
      expect(managedOf(gitDir)).toBe(real[6]!.oid)
      const repaired = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(Effect.provide(layer))
      expect(repaired.open).toBe(false)
      expect(repaired.facts).toContain(`blame:${real[2]!.oid}`)
      const state = (yield* db.journal.load(lineage))!
      expect(state.closed.map((c) => [c.outcome, c.blamed])).toEqual([["dropped", [real[2]!.oid]]])
      const rebuilt = managedOf(gitDir)
      expect(gitIn(gitDir, "--git-dir", gitDir, "rev-parse", refsOf(lineage).recovery(1))).toBe(real[6]!.oid)
      expect(gitIn(gitDir, "--git-dir", gitDir, "log", "--format=%s", rebuilt)).toBe("c6\nc5\nc4\nc3\nc1\nc0")
      // The rebuilt commits are derived in order; the held arrival was built on the replaced tip and is refused.
      expect(repaired.drained.map((d) => d.tag)).toEqual(["accepted", "accepted", "accepted", "accepted", "refused"])
      expect(repaired.drained.at(-1)!.oid).toBe(real[7]!.oid)
      const again = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(Effect.provide(layer))
      expect(again).toEqual({ steps: 0, facts: [], open: false, drained: [] })
    }))

  it.effect("keeps every held commit not yet disposed when the drain stops mid-way, and resumes it", () =>
    Effect.gen(function*() {
      const { accept, authority, db, layerOf, real } = yield* gitLine(8, undefined, 6)
      const layer = layerOf(authority)
      yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layer))
      yield* accept(real[6]!)
      yield* accept(real[7]!)
      // The observation goes away after the first held commit is derived: the drain stops with a port failure.
      const good = observation(simpleWorld(8), () => real)
      let inspections = 0
      const flaky = {
        ...good,
        inspect: (key: string, demand: Parameters<typeof good.inspect>[1]) =>
          ++inspections > 1
            ? Effect.fail(new ObservationError({ reason: "unavailable", key }))
            : good.inspect(key, demand)
      }
      const stopped = yield* Effect.flip(
        RepairFlow.repair(init, { issuer: HOST }).pipe(
          Effect.provide(Layer.merge(layer, Layer.succeed(Observation, flaky)))
        )
      )
      expect(stopped.detail).toBe("observation:unavailable")
      const held = (yield* db.journal.load(lineage))!.held
      // Four survivors were queued ahead of the held arrival; only the first one left the queue, by its derivation.
      expect(held.map((commit) => commit.order)).toEqual([4, 5, 6, 7])
      expect(held.at(-1)!.oid).toBe(real[7]!.oid)
      const resumed = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(Effect.provide(layer))
      expect(resumed.drained.map((d) => d.tag)).toEqual(["accepted", "accepted", "accepted", "refused"])
      expect((yield* db.journal.load(lineage))!.held).toEqual([])
    }))

  it.effect("keeps a request pending when the authority refuses, and reports a lost lease to the reducer", () =>
    Effect.gen(function*() {
      const { authority, db, gitDir, layerOf, real } = yield* gitLine(4)
      yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layerOf(authority)))
      const refused = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(
        Effect.provide(layerOf(failingRefs(authority, "acquire", "expected_mismatch")))
      )
      expect(refused.facts.at(-1)).toBe("ref_refused:acquire:expected_mismatch")
      expect(refused.open).toBe(true)
      for (const reason of ["lease_expired", "stale_fence"] as const) {
        const lost = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(
          Effect.provide(layerOf(failingRefs(authority, "replace", reason)))
        )
        expect(lost.facts).toContain("lease_lost")
        expect(lost.facts.at(-1)).toBe("ref_refused:acquire:conflict")
        // The lease the reducer gave up lapses: expiry revokes its authority.
        yield* TestClock.adjust("31 seconds")
      }
      const unavailable = yield* RepairFlow.repair(init, { issuer: HOST, maxSteps: 2 }).pipe(
        Effect.provide(layerOf(failingRefs(authority, "replace", "unavailable")))
      )
      expect(unavailable.facts.at(-1)).toBe("ref_refused:replace:unavailable")
      const stuck = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(
        Effect.provide(layerOf(failingRefs(authority, "release", "conflict")))
      )
      expect(stuck.facts.at(-1)).toBe("ref_refused:release:conflict")
      const done = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(Effect.provide(layerOf(authority)))
      expect(done.open).toBe(false)
      expect(managedOf(gitDir)).not.toBe(real[3]!.oid)
      const probeLost = yield* gitLine(3)
      yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(probeLost.layerOf(probeLost.authority)))
      const error = yield* Effect.flip(
        RepairFlow.repair(init, { issuer: HOST }).pipe(
          Effect.provide(probeLost.layerOf(
            probeLost.authority,
            (key) => Effect.fail(new RunnerError({ reason: "unavailable", key }))
          ))
        )
      )
      expect(error.detail).toBe("runner:unavailable")
    }))

  it.effect("freezes the original tip whole on a textual conflict", () =>
    Effect.gen(function*() {
      const { authority, db, gitDir, layerOf, real } = yield* gitLine(4, (i) => i >= 2 ? "f2.txt" : `f${i}.txt`)
      yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layerOf(authority)))
      const blocked = yield* RepairFlow.repair(init, { issuer: HOST }).pipe(Effect.provide(layerOf(authority)))
      expect(blocked.open).toBe(true)
      const state = (yield* db.journal.load(lineage))!
      expect(state.incident).toMatchObject({ phase: "blocked", outcome: "textual_conflict", blocked: [real[3]!.oid] })
      expect(state.headLock).toBe(null)
      expect(managedOf(gitDir)).toBe(real[3]!.oid)
    }))

  it.effect("runs as a durable flow", () =>
    Effect.gen(function*() {
      const { authority, db, layerOf } = yield* gitLine(4)
      yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layerOf(authority)))
      const incident = (yield* db.journal.load(lineage))!.incident!.id
      const flows = RepairFlow.layer.pipe(Layer.provideMerge(Layer.mergeAll(engine, layerOf(authority))))
      const repaired = yield* withFlows(flows, RepairFlow.RepairFlow.execute({ line: init, issuer: HOST, incident }))
      expect(repaired.facts).toContain(`released:1`)
      expect(repaired.open).toBe(false)
      const broken = RepairFlow.layer.pipe(Layer.provideMerge(Layer.mergeAll(
        engine,
        layerOf(authority),
        Layer.succeed(
          Journal,
          { ...db.journal, outbox: () => Effect.fail(new JournalError({ reason: "unavailable", lineage })) }
        )
      )))
      const failed = yield* Effect.flip(
        withFlows(broken, RepairFlow.RepairFlow.execute({ line: init, issuer: HOST, incident: "x" }))
      )
      expect(String(failed)).toContain("journal:unavailable")
    }))
})

describe("Line", () => {
  it.effect("reads the pending requests of a kind and acknowledges them once", () =>
    Effect.gen(function*() {
      const db = store()
      yield* deriveAll(db, commits.slice(0, 1))
      const layer = ports(db, { runner: runner(db, lineage, () => null) })
      const state = yield* Line.loadLine(lineage).pipe(Effect.provide(layer))
      const scheduled = yield* Line.applyEvent(state, {
        tag: "Diverged",
        base: "c0",
        proposed: "c0",
        predicate: "p",
        trigger: "guard"
      }).pipe(Effect.provide(layer))
      const pending = yield* Line.pendingOf(lineage, ["probe"]).pipe(Effect.provide(layer))
      expect(pending.map((r) => r.key)).toEqual(scheduled.requests.map((r) => r.key))
      yield* Line.acknowledge(lineage, pending[0]!.key).pipe(Effect.provide(layer))
      yield* Line.acknowledge(lineage, pending[0]!.key).pipe(Effect.provide(layer))
      expect(yield* Line.pendingOf(lineage, ["probe"]).pipe(Effect.provide(layer))).toEqual([])
    }))
})
