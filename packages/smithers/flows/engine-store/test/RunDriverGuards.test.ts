import { describe, expect, it } from "@effect/vitest"
import { FlowEngine } from "@smthrs/engine"
import { Flow, FlowRuntime } from "@smthrs/flow"
import { Journal } from "@smthrs/journal"
import { Ownership, RunStore } from "@smthrs/run-store"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Metric from "effect/Metric"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import { SqlClient } from "effect/sql/SqlClient"
import { TestClock } from "effect/testing"
import * as DurableEngineState from "../src/DurableEngineState.ts"
import * as JournalRecords from "../src/internal/JournalRecords.ts"
import * as RunDriver from "../src/internal/RunDriver.ts"
import * as Retention from "../src/Retention.ts"
import { OutputContract, PayloadDeclaration } from "../src/RunState.ts"
import * as TestStores from "../src/test/TestStores.ts"
import * as WakeBus from "../src/WakeBus.ts"
import { executeAndDrain } from "./ExecuteAndDrain.ts"
import { opaqueHandlerBody } from "./fixtures/OpaqueHandlerBody.ts"
import { withCrypto } from "./Sha256.ts"

// Guards in the run driver that the rest of the suite reaches without
// pinning: each test fails when its guard is dropped.

const GuardFlow = Flow.make("RunDriverGuards/Flow", {
  payload: {},
  success: Schema.String,
  body: opaqueHandlerBody
})

const owner: Ownership.OwnerId = { hostId: "guard-host", pid: 7, nonce: "guard" }

const fakeEngine = {} as unknown as FlowRuntime.FlowRuntime["Service"]

const stateJson = (extra: Readonly<Record<string, unknown>> = {}) =>
  JSON.stringify({ version: 1, flowName: GuardFlow._tag, payload: {}, capabilityCeilings: [], ...extra })

const makeDriver = (options: Partial<RunDriver.Dependencies> = {}) =>
  RunDriver.make({
    owner,
    journalSource: "run-driver-guards",
    isAlive: () => Effect.succeed(false),
    engine: Effect.succeed(fakeEngine),
    ...options
  })

const provideStores = <A, E, R>(
  effect: Effect.Effect<A, E, R | Journal.Journal | RunStore.RunStore>
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(TestStores.layer()),
    Effect.provide(DurableEngineState.layerMemory)
  )

const provideSqlStores = <A, E, R>(
  effect: Effect.Effect<A, E, R | Journal.Journal | RunStore.RunStore | DurableEngineState.DurableEngineState>
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(Layer.provideMerge(DurableEngineState.layer, TestStores.matrixLayer()))
  )

/** The total of every series of a counter or histogram `id`. */
const total = (snapshot: ReadonlyArray<Metric.Metric.Snapshot>, id: string): number =>
  snapshot
    .filter((entry) => entry.id === id)
    .reduce((sum, entry) => sum + (entry.state as { readonly count: number }).count, 0)

const decisionsFor = (runId: string) =>
  Effect.gen(function*() {
    const journal = yield* Journal.Journal
    yield* journal.flush
    const page = yield* JournalRecords.entries(runId, undefined, 100)
    return page.entries
      .filter((entry) => entry.eventType === "flows.engine.run-decision")
      .map((entry) => (entry.payload as { decision: string }).decision)
  })

const origin = { door: "flow", actor: "unknown", admittedAtMs: 0 }

describe("RunDriver guards", () => {
  it.effect("asks the liveness check nothing about a fresh claim it cannot judge", () =>
    Effect.gen(function*() {
      const asked: Array<Ownership.OwnerId> = []
      // A probe of this host's pids says nothing about a process on another host.
      const crashed = { hostId: "another-host", pid: 404, nonce: "crashed" }
      const row = yield* withCrypto(provideStores(Effect.gen(function*() {
        const store = yield* RunStore.RunStore
        // A probe that would give up any claimant it is asked about.
        const driver = yield* makeDriver({
          isAlive: (claimant) =>
            Effect.sync(() => {
              asked.push(claimant)
              return false
            })
        })
        yield* store.create("unasked-claim", stateJson())
        yield* store.claim(
          "unasked-claim",
          { status: "pending", owner: null, heartbeatAtMs: null },
          crashed,
          yield* Clock.currentTimeMillis
        )
        yield* TestClock.adjust(29_000)
        yield* driver.register(GuardFlow, () => Effect.succeed("driven"))
        yield* driver.resume(GuardFlow, "unasked-claim")
        return yield* store.get("unasked-claim")
      })))
      expect(asked).toEqual([])
      expect(row.claim).toEqual(crashed)
    }))

  it.effect("schedules no pending admission whose registration changed while it was admitted", () =>
    Effect.gen(function*() {
      const calls = { first: 0, second: 0 }
      // The pending sweep reads admissions from the SQL engine state.
      const statuses = yield* withCrypto(provideSqlStores(Effect.gen(function*() {
        const store = yield* RunStore.RunStore
        const first = yield* Scope.make()
        const second = yield* Scope.make()
        yield* Effect.addFinalizer(() =>
          Scope.close(first, Exit.void).pipe(Effect.andThen(Scope.close(second, Exit.void)))
        )
        let replace = true
        const driver: RunDriver.Service = yield* makeDriver({
          // The flow's registration changes hands while the sweep asks.
          canExecute: () => {
            if (!replace) return Effect.succeed(true)
            replace = false
            return Scope.close(first, Exit.void).pipe(
              Effect.andThen(
                driver.register(GuardFlow, () =>
                  Effect.sync(() => {
                    calls.second++
                    return "second"
                  })).pipe(Scope.provide(second))
              ),
              Effect.as(true)
            )
          }
        })
        yield* store.create("replaced", stateJson())
        yield* driver.register(GuardFlow, () =>
          Effect.sync(() => {
            calls.first++
            return "first"
          })).pipe(Scope.provide(first))
        // Old enough for the pending sweep, then one sweep tick at a time.
        yield* TestClock.adjust(Ownership.heartbeatStaleAfter)
        // A tick's sweep is real I/O on PostgreSQL, so it settles in real
        // time, not within the tick's yields: advance one heartbeat at a time
        // and poll between ticks until the sweep has done what is awaited.
        const tickUntil = <E>(done: Effect.Effect<boolean, E>) =>
          Effect.gen(function*() {
            for (let turn = 0; turn < 20 && !(yield* done); turn++) {
              yield* TestClock.adjust(Ownership.heartbeatInterval)
              for (let poll = 0; poll < 250 && !(yield* done); poll++) {
                yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 2)))
              }
            }
          })
        yield* tickUntil(Effect.sync(() => !replace))
        const afterSwap = (yield* store.get("replaced")).status
        const callsAfterSwap = { ...calls }
        yield* tickUntil(Effect.map(store.get("replaced"), (row) => RunStore.isTerminalRunStatus(row.status)))
        return { afterSwap, callsAfterSwap, settled: (yield* store.get("replaced")).status }
      })))
      // The tick that changed the registration drives nothing; a later one
      // asks again under the registration now serving the flow.
      expect(statuses.afterSwap).toBe("pending")
      expect(statuses.callsAfterSwap).toEqual({ first: 0, second: 0 })
      expect(statuses.settled).toBe("completed")
      expect(calls).toEqual({ first: 0, second: 1 })
    }))

  it.effect("distinguishes an incompatible output schema from a changed payload declaration before admission", () =>
    withCrypto(provideStores(Effect.gen(function*() {
      const driver = yield* makeDriver()
      const flow = GuardFlow.annotate(OutputContract, "original").annotate(PayloadDeclaration, {
        value: "first",
        recorded: () => "first"
      })
      let calls = 0
      yield* driver.register(flow, () => Effect.sync(() => String(++calls)))
      const options = { executionId: "registered", payload: {}, discard: false } as const
      for (
        const [other, reason] of [
          [flow.annotate(OutputContract, "different"), "output schema"],
          [flow.annotate(PayloadDeclaration, { value: "second", recorded: () => "second" }), "declaration"]
        ] as const
      ) {
        const exit = yield* Effect.exit(driver.execute(other, options))
        expect(Exit.isFailure(exit) && exit.cause.reasons.find(Cause.isDieReason)?.defect).toMatchObject({
          code: "flow_not_registered",
          flowName: flow._tag,
          message: `Flow ${flow._tag} is not registered with this ${reason}`
        })
      }
      expect(calls).toBe(0)
      expect(yield* driver.execute(flow, options)).toMatchObject({ _tag: "Complete", exit: Exit.succeed("1") })
      const replacement = flow.annotate(OutputContract, "different")
      yield* driver.register(replacement, () => Effect.sync(() => String(++calls)))
      const reuse = yield* Effect.exit(driver.execute(replacement, options))
      expect(Exit.isFailure(reuse) && reuse.cause.reasons.find(Cause.isDieReason)?.defect).toMatchObject({
        code: "execution_identity_conflict",
        field: "flow",
        actual: `${flow._tag} with a changed output schema`
      })
      expect(calls).toBe(1)
    }))))

  it.effect("joins the recorded handoff only after retention removes its predecessor", () =>
    withCrypto(provideSqlStores(Effect.gen(function*() {
      const driver = yield* makeDriver()
      const store = yield* RunStore.RunStore
      const retention = yield* Retention.make()
      const sql = yield* SqlClient
      const root = FlowEngine.Round.initial("retained")
      const one = yield* FlowEngine.Round.executionId({ ...root, ordinal: 1 })
      const tip = yield* FlowEngine.Round.executionId({ ...root, ordinal: 2 })
      const calls: Array<string> = []
      yield* driver.register(GuardFlow, () =>
        Effect.gen(function*() {
          const instance = yield* FlowRuntime.FlowInstance
          calls.push(instance.executionId)
          if (instance.executionId !== tip) {
            instance.handoff = new Flow.Handoff({ flow: GuardFlow._tag, payload: {} })
          }
          return "done"
        }))
      const join = (previousExecutionId: string, payload: Record<string, boolean> = {}) =>
        driver.execute(GuardFlow, {
          executionId: tip,
          payload,
          discard: false,
          round: { ...root, ordinal: 2, previousExecutionId }
        })
      const refused = (previous: string) =>
        Effect.gen(function*() {
          const exit = yield* Effect.exit(join(previous))
          expect(Exit.isFailure(exit) && exit.cause.reasons.find(Cause.isDieReason)?.defect).toMatchObject({
            code: "execution_identity_conflict",
            field: "parent",
            executionId: tip,
            actual: previous
          })
        })
      yield* executeAndDrain(driver, GuardFlow, { executionId: "retained", payload: {}, discard: true })
      yield* executeAndDrain(driver, GuardFlow, {
        executionId: one,
        payload: {},
        discard: true,
        round: { ...root, ordinal: 1, previousExecutionId: "retained" }
      })
      const result = yield* join(one)
      expect(result).toMatchObject({ _tag: "Complete", exit: Exit.succeed("done") })
      yield* refused("foreign")
      // A rewritten link with its predecessor still present is not compaction.
      yield* sql`UPDATE flows_runs SET parent_run_id = 'retained' WHERE run_id = ${tip}`
      yield* refused(one)
      yield* sql`UPDATE flows_runs SET parent_run_id = ${one} WHERE run_id = ${tip}`
      expect((yield* retention.pruneSupersededRounds("retained")).runIds).toEqual([one])
      expect((yield* store.get(tip)).parentRunId).toBe("retained")
      yield* refused("foreign")
      // The rewritten foreign key is not a handoff from round zero.
      yield* refused("retained")
      const changed = yield* Effect.exit(join(one, { changed: true }))
      expect(Exit.isFailure(changed) && changed.cause.reasons.find(Cause.isDieReason)?.defect).toMatchObject({
        code: "execution_identity_conflict",
        field: "payload",
        executionId: tip
      })
      expect(yield* join(one)).toEqual(result)
      expect(calls).toEqual(["retained", one, tip])
      yield* sql`DELETE FROM flows_journal_events WHERE run_id = ${tip} AND event_type = 'flows.engine.run-decision'`
      yield* refused(one)
    }))))

  it.effect("counts a run started only when it opens a lineage", () =>
    Effect.gen(function*() {
      const snapshot = yield* withCrypto(provideStores(Effect.gen(function*() {
        const driver = yield* makeDriver()
        yield* driver.register(GuardFlow, () => Effect.succeed("driven"))
        yield* driver.execute(GuardFlow, { executionId: "opens-lineage", payload: {}, discard: true })
        yield* driver.execute(GuardFlow, {
          executionId: "joins-lineage",
          payload: {},
          discard: true,
          round: { ...FlowEngine.Round.initial("opens-lineage"), ordinal: 1, previousExecutionId: "opens-lineage" }
        })
        return yield* Metric.snapshot
      }))).pipe(Effect.provideService(Metric.MetricRegistry, new Map()))
      expect(total(snapshot, "flows_runs_started")).toBe(1)
    }))

  it.effect("measures the delay to a first step only for a lineage's first round", () =>
    Effect.gen(function*() {
      const snapshot = yield* withCrypto(provideStores(Effect.gen(function*() {
        const store = yield* RunStore.RunStore
        const driver = yield* makeDriver()
        yield* driver.register(GuardFlow, () => Effect.succeed("driven"))
        yield* store.create("first-round", stateJson({ origin }), { lineageId: "first-round", roundOrdinal: 0 })
        yield* store.create("later-round", stateJson({ origin }), {
          parentRunId: "first-round",
          lineageId: "first-round",
          roundOrdinal: 1
        })
        yield* driver.resume(GuardFlow, "first-round")
        yield* driver.resume(GuardFlow, "later-round")
        expect((yield* store.get("later-round")).status).toBe("completed")
        return yield* Metric.snapshot
      }))).pipe(Effect.provideService(Metric.MetricRegistry, new Map()))
      expect(total(snapshot, "flows_run_first_step_ms")).toBe(1)
    }))

  it.effect("consumes every completion at activation and still serves the run's own to its body", () =>
    Effect.gen(function*() {
      const seen = yield* withCrypto(provideStores(Effect.gen(function*() {
        const store = yield* RunStore.RunStore
        const state = yield* DurableEngineState.DurableEngineState
        const driver = yield* makeDriver()
        yield* store.create("own-signal", stateJson())
        for (const deferredName of ["signal", "@smthrs/engine/parent-settled/child"]) {
          yield* state.completeDeferred({
            flowName: GuardFlow._tag,
            executionId: "own-signal",
            deferredName,
            exit: { _tag: "Success", value: null },
            completedAtMs: 0
          })
        }
        let seen: { readonly listed: ReadonlyArray<string>; readonly signal: boolean } | undefined
        yield* driver.register(
          GuardFlow,
          () =>
            Effect.gen(function*() {
              const listed = (yield* state.completedDeferreds(GuardFlow._tag, "own-signal")).map((row) =>
                row.deferredName
              )
              const address = { flowName: GuardFlow._tag, executionId: "own-signal", deferredName: "signal" }
              seen = { listed, signal: Option.isSome(yield* state.deferred(address)) }
              return "driven"
            })
        )
        yield* driver.resume(GuardFlow, "own-signal")
        return seen
      })))
      // No completion stays a wake once the run is active (issue #4751), and the body still reads its own.
      expect(seen).toEqual({ listed: [], signal: true })
    }))

  it.effect("records a parent edge once however often its child is admitted under it", () =>
    Effect.gen(function*() {
      const decisions = yield* withCrypto(provideStores(Effect.gen(function*() {
        const store = yield* RunStore.RunStore
        const driver = yield* makeDriver()
        yield* driver.register(GuardFlow, () => Effect.succeed("driven"))
        yield* store.create("edge-parent", stateJson())
        const parent = FlowEngine.makeInstance(GuardFlow, "edge-parent")
        for (let admission = 0; admission < 2; admission++) {
          yield* driver.execute(GuardFlow, { executionId: "edge-child", payload: {}, discard: true, parent })
        }
        return yield* decisionsFor("edge-child")
      })))
      expect(decisions.filter((decision) => decision === "parent-recorded")).toHaveLength(1)
    }))

  it.effect("announces nothing for a cancellation whose transition lost its fence", () =>
    Effect.gen(function*() {
      const wakes: Array<string> = []
      const row = yield* withCrypto(provideStores(Effect.gen(function*() {
        const base = yield* RunStore.RunStore
        const fenceLost = RunStore.makeNoop({
          ...base,
          transitionOwned: (runId, claimant, status, state, guard) =>
            status === "cancelled"
              ? base.transitionOwned(runId, { hostId: "other", pid: 1, nonce: "other" }, status, state, guard)
              : base.transitionOwned(runId, claimant, status, state, guard)
        })
        const driver = yield* makeDriver({
          wakeBus: WakeBus.makeNoop({ wake: (runId) => Effect.sync(() => void wakes.push(runId)) })
        }).pipe(Effect.provideService(RunStore.RunStore, fenceLost))
        const running = yield* Deferred.make<void>()
        yield* driver.register(GuardFlow, () => Deferred.succeed(running, undefined).pipe(Effect.andThen(Effect.never)))
        const fiber = yield* executeAndDrain(driver, GuardFlow, {
          executionId: "lost-cancel",
          payload: {},
          discard: true
        }).pipe(Effect.forkChild({ startImmediately: true }))
        yield* Deferred.await(running)
        yield* driver.interrupt(GuardFlow, "lost-cancel")
        yield* Fiber.await(fiber)
        return yield* base.get("lost-cancel")
      })))
      expect(row.status).toBe("running")
      expect(wakes).not.toContain("lost-cancel")
    }))
})
