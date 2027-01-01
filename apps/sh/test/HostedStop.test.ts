import { DatabaseSync } from "node:sqlite"
import { Effect, Fiber } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { describe, expect, it } from "vitest"
import { HubTransportError } from "../src/protocol/Errors.ts"
import {
  validComputeAbsentReceipt,
  validStopOutcome,
  validStopReceipt,
} from "../worker/SandboxStop.ts"
import {
  stopHostedRuntime,
  wakeHostedRuntime,
  requireSettledHostedAbsence,
  bindHostedStop,
  settleHostedLiveStart,
  type StopJournal,
} from "../worker/HostedStop.ts"
// Fault injection covers destructive-operation ordering; the real provider's
// snapshot/stop/restore runs in HostedTerminalBrowser.test.ts.
const state = () => {
  const database = new DatabaseSync(":memory:")
  database.exec("CREATE TABLE state (k TEXT PRIMARY KEY, v TEXT NOT NULL)")
  const journal: StopJournal = {
    claim: (key, value) =>
      Effect.sync(() => {
        database
          .prepare("INSERT OR IGNORE INTO state(k,v) VALUES(?,?)")
          .run(key, value)
        return (
          database.prepare("SELECT v FROM state WHERE k = ?").get(key)?.v ===
          value
        )
      }),
    list: (prefix) =>
      Effect.sync(() =>
        database
          .prepare("SELECT k,v FROM state WHERE substr(k,1,?) = ?")
          .all(prefix.length, prefix)
          .map((row) => ({ key: String(row.k), value: String(row.v) })),
      ),

    get: key => Effect.sync(() => (database.prepare("SELECT v FROM state WHERE k = ?").get(key)?.v as string | undefined) ?? null),
    put: (key, value) => Effect.sync(() => { database.prepare("INSERT INTO state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(key, value) }),
  }
  return { journal, close: () => database.close() }
}
const identity = { sandboxId: "sandbox", operationId: "stop-operation" }
const failure = () => new HubTransportError({ code: "checkpoint_required", message: "Checkpoint unavailable.", status: 503 })
describe("stop safety under failed host services", () => {
  it("fences an accepted but unsettled start, then checkpoints the same late live generation", async () => {
    const store = state()
    let live = false
    let dispatched = 0
    const container = {
      running: Effect.sync(() => live),
      inspect: () => Effect.sync(() => (live ? { image: "image" } : null)),
      signal: () =>
        Effect.sync(() => {
          live = false
        }),
      monitor: () => Effect.void,
    }
    const stop = () =>
      stopHostedRuntime({
        ...identity,
        journal: store.journal,
        container,
        quiesce: Effect.void,
        certifyAbsentStart: requireSettledHostedAbsence(
          store.journal,
          identity.sandboxId,
          true,
        ),
        missingCheckpoint: Effect.succeed(true),
        checkpoint: () =>
          Effect.succeed({
            kind: "snapshot" as const,
            id: "late-start-snapshot",
            image: "image",
            size: 1,
          }),
      })
    try {
      const start = wakeHostedRuntime({
        journal: store.journal,
        sandboxId: identity.sandboxId,
        running: container.running,
        wake: () => {
          dispatched++
          return Effect.fail(new Error("Provider accepted, reply lost"))
        },
      })
      await Effect.runPromise(Effect.flip(start))
      const pending = JSON.parse(
        (await Effect.runPromise(store.journal.get("runtime-start-state")))!,
      )
      expect(pending).toMatchObject({
        sandboxId: identity.sandboxId,
        generation: 1,
        status: "pending",
      })
      expect((await Effect.runPromise(Effect.flip(stop()))).code).toBe(
        "stop_start_unsettled",
      )
      expect(
        await Effect.runPromise(
          store.journal.get("terminal-stop/receipt/stop-operation"),
        ),
      ).toBeNull()
      expect(await Effect.runPromise(Effect.flip(start))).toMatchObject({
        code: "stop_start_unsettled",
      })
      expect(dispatched).toBe(1)
      // The original accepted provider request materializes after the failed Stop.
      live = true
      expect(await Effect.runPromise(stop())).toMatchObject({
        checkpointKind: "snapshot",
        checkpointId: "late-start-snapshot",
        computeStopped: true,
      })
      expect(live).toBe(false)
      expect(dispatched).toBe(1)
    } finally {
      store.close()
    }
  })
  it("settles only a successful wake generation and reattaches pending or legacy live compute without another start", async () => {
    for (const legacy of [false, true]) {
      const store = state()
      let live = false
      try {
        if (legacy)
          await Effect.runPromise(
            store.journal.put("runtime-start-intent", "true"),
          )
        if (legacy) {
          expect(
            (
              await Effect.runPromise(
                Effect.flip(
                  requireSettledHostedAbsence(
                    store.journal,
                    identity.sandboxId,
                    true,
                  ),
                ),
              )
            ).code,
          ).toBe("stop_start_unsettled")
          live = true
        }
        const result = await Effect.runPromise(
          wakeHostedRuntime({
            journal: store.journal,
            sandboxId: identity.sandboxId,
            running: Effect.sync(() => live),
            wake: (existingOnly) =>
              Effect.sync(() => {
                expect(existingOnly).toBe(legacy)
                live = true
                return existingOnly ? "running" : "started"
              }),
          }),
        )
        expect(result).toBe(legacy ? "running" : "started")
        expect(
          JSON.parse(
            (await Effect.runPromise(
              store.journal.get("runtime-start-state"),
            ))!,
          ),
        ).toMatchObject({ generation: 1, status: "settled" })
        await Effect.runPromise(
          requireSettledHostedAbsence(store.journal, identity.sandboxId, true),
        )
        await Effect.runPromise(
          store.journal.put(
            "runtime-start-state",
            JSON.stringify({
              version: 1,
              sandboxId: identity.sandboxId,
              generation: 2,
              status: "pending",
            }),
          ),
        )
        await Effect.runPromise(
          wakeHostedRuntime({
            journal: store.journal,
            sandboxId: identity.sandboxId,
            running: Effect.succeed(true),
            wake: (existingOnly) =>
              Effect.sync(() => {
                expect(existingOnly).toBe(true)
                return "running"
              }),
          }),
        )
        expect(
          JSON.parse(
            (await Effect.runPromise(
              store.journal.get("runtime-start-state"),
            ))!,
          ),
        ).toMatchObject({ generation: 2, status: "settled" })
      } finally {
        store.close()
      }
    }
  })
  it("keeps never-started pristine and legacy live Stop compatible while legacy absence remains unconfirmed", async () => {
    const store = state()
    let live = true
    try {
      await Effect.runPromise(
        requireSettledHostedAbsence(store.journal, identity.sandboxId, false),
      )
      await Effect.runPromise(store.journal.put("runtime-start-intent", "true"))
      expect(
        (
          await Effect.runPromise(
            Effect.flip(
              requireSettledHostedAbsence(
                store.journal,
                identity.sandboxId,
                true,
              ),
            ),
          )
        ).code,
      ).toBe("stop_start_unsettled")
      const receipt = await Effect.runPromise(
        stopHostedRuntime({
          ...identity,
          journal: store.journal,
          quiesce: Effect.void,
          certifyAbsentStart: requireSettledHostedAbsence(
            store.journal,
            identity.sandboxId,
            true,
          ),
          checkpoint: () =>
            Effect.succeed({
              kind: "snapshot" as const,
              id: "legacy-snapshot",
              image: "image",
              size: 1,
            }),
          container: {
            running: Effect.sync(() => live),
            inspect: () =>
              Effect.sync(() => (live ? { image: "image" } : null)),
            signal: () =>
              Effect.sync(() => {
                live = false
              }),
            monitor: () => Effect.void,
          },
        }),
      )
      expect(receipt).toMatchObject({
        checkpointKind: "snapshot",
        computeStopped: true,
      })
    } finally {
      store.close()
    }
  })
  it("atomically binds competing stop identities and retains old per-operation ownership", async () => {
    const store = state()
    try {
      const attempts = await Effect.runPromise(
        Effect.all(
          ["first", "second"].map((operationId) =>
            bindHostedStop(store.journal, identity.sandboxId, operationId).pipe(
              Effect.match({
                onSuccess: () => operationId,
                onFailure: (error) => error.code,
              }),
            ),
          ),
          { concurrency: "unbounded" },
        ),
      )
      expect(
        attempts.filter((value) => value === "stop_identity_conflict"),
      ).toHaveLength(1)
      const accepted = attempts.find(
        (value) => value !== "stop_identity_conflict",
      )!
      await Effect.runPromise(
        bindHostedStop(store.journal, identity.sandboxId, accepted),
      )
    } finally {
      store.close()
    }
    for (const kind of ["checkpoint", "receipt", "flow"] as const) {
      const legacy = state()
      try {
        const key =
          kind === "flow"
            ? "stop-flow/identity/stop-operation"
            : "terminal-stop/" + kind + "/stop-operation"
        const value =
          kind === "flow"
            ? identity.sandboxId
            : JSON.stringify({
                ...identity,
                kind: "snapshot",
                id: "saved",
                image: "image",
                size: 1,
              })
        await Effect.runPromise(legacy.journal.put(key, value))
        expect(
          (
            await Effect.runPromise(
              Effect.flip(
                bindHostedStop(
                  legacy.journal,
                  identity.sandboxId,
                  "foreign-operation",
                ),
              ),
            )
          ).code,
        ).toBe("stop_identity_conflict")
        await Effect.runPromise(
          bindHostedStop(
            legacy.journal,
            identity.sandboxId,
            identity.operationId,
          ),
        )
        expect(
          (
            await Effect.runPromise(
              Effect.flip(
                bindHostedStop(
                  legacy.journal,
                  "foreign-sandbox",
                  identity.operationId,
                ),
              ),
            )
          ).code,
        ).toBe("stop_identity_conflict")
      } finally {
        legacy.close()
      }
    }
  })
  it("rejects a distinct operation after a real successful checkpoint instead of manufacturing absence", async () => {
    const store = state()
    try {
      const first = () =>
        stopHostedRuntime({
          ...identity,
          journal: store.journal,
          quiesce: Effect.void,
          checkpoint: () =>
            Effect.succeed({ kind: "pristine" as const, id: "saved" }),
          container: {
            running: Effect.succeed(false),
            inspect: () => Effect.succeed(null),
            signal: () => Effect.die("No signal"),
            monitor: () => Effect.void,
          },
        })
      expect(await Effect.runPromise(first())).toMatchObject({
        checkpointId: "saved",
      })
      const second = stopHostedRuntime({
        ...identity,
        operationId: "foreign-operation",
        journal: store.journal,
        quiesce: Effect.die("Foreign operation must fail before quiesce"),
        checkpoint: () => Effect.die("Must not replace checkpoint"),
        missingCheckpoint: Effect.succeed(true),
        container: {
          running: Effect.die("Must not observe for foreign operation"),
          inspect: () => Effect.succeed(null),
          signal: () => Effect.die("No signal"),
          monitor: () => Effect.void,
        },
      })
      expect((await Effect.runPromise(Effect.flip(second))).code).toBe(
        "stop_identity_conflict",
      )
      expect(
        await Effect.runPromise(
          store.journal.get("terminal-stop/receipt/foreign-operation"),
        ),
      ).toBeNull()
      expect(await Effect.runPromise(first())).toMatchObject({
        checkpointId: "saved",
      })
    } finally {
      store.close()
    }
  })
  it("persists positive live settlement before snapshot so retry survives a lost post-signal observation", async () => {
    const store = state()
    let live = true
    let inspectCalls = 0
    let failFinalInspect = true
    let snapshots = 0
    const run = () =>
      stopHostedRuntime({
        ...identity,
        journal: store.journal,
        quiesce: Effect.void,
        certifyLiveStart: settleHostedLiveStart(
          store.journal,
          identity.sandboxId,
        ),
        certifyAbsentStart: requireSettledHostedAbsence(
          store.journal,
          identity.sandboxId,
          true,
        ),
        checkpoint: () =>
          Effect.gen(function* () {
            const settled = JSON.parse(
              (yield* store.journal.get("runtime-start-state"))!,
            )
            expect(settled).toMatchObject({ generation: 2, status: "settled" })
            snapshots++
            return {
              kind: "snapshot" as const,
              id: "settled-capture",
              image: "image",
              size: 3,
            }
          }),
        container: {
          running: Effect.sync(() => live),
          inspect: () =>
            Effect.suspend(() => {
              inspectCalls++
              return failFinalInspect && inspectCalls === 2
                ? Effect.fail(new Error("Injected provider observation loss"))
                : Effect.succeed(live ? { image: "image" } : null)
            }),
          signal: () =>
            Effect.sync(() => {
              live = false
            }),
          monitor: () => Effect.void,
        },
      })
    try {
      await Effect.runPromise(store.journal.put("runtime-start-intent", "true"))
      await Effect.runPromise(
        store.journal.put(
          "runtime-start-state",
          JSON.stringify({
            version: 1,
            sandboxId: identity.sandboxId,
            generation: 2,
            status: "pending",
          }),
        ),
      )
      expect((await Effect.runPromise(Effect.flip(run()))).code).toBe(
        "stop_observation_failed",
      )
      expect(
        JSON.parse(
          (await Effect.runPromise(store.journal.get("runtime-start-state")))!,
        ).status,
      ).toBe("settled")
      expect(
        JSON.parse(
          (await Effect.runPromise(
            store.journal.get("terminal-stop/checkpoint/stop-operation"),
          ))!,
        ).id,
      ).toBe("settled-capture")
      expect(
        await Effect.runPromise(
          store.journal.get("terminal-stop/receipt/stop-operation"),
        ),
      ).toBeNull()
      failFinalInspect = false
      expect(await Effect.runPromise(run())).toMatchObject({
        checkpointKind: "snapshot",
        checkpointId: "settled-capture",
        computeStopped: true,
      })
      expect(snapshots).toBe(1)
    } finally {
      store.close()
    }
  })
  it("does not signal compute if its checkpoint fails", async () => {
    const store = state()
    try {
      const error = await Effect.runPromise(Effect.flip(stopHostedRuntime({
        ...identity, journal: store.journal, quiesce: Effect.void,
        checkpoint: () => Effect.fail(failure()),
        container: {
          running: Effect.succeed(true), inspect: () => Effect.die("Unexpected inspection"),
          signal: () => Effect.die("Unsafe signal before checkpoint"), monitor: () => Effect.die("Unexpected monitor"),
        },
      })))
      expect(error.code).toBe("checkpoint_required")
      expect(await Effect.runPromise(store.journal.get("terminal-stop/receipt/stop-operation"))).toBeNull()
    }
    finally {
      store.close()
    }
  })
  it("retains the earlier recovery proof when a live retry cannot checkpoint", async () => {
    const store = state()
    try {
      await Effect.runPromise(store.journal.put("terminal-stop/checkpoint/stop-operation", JSON.stringify({ ...identity, kind: "snapshot", id: "snapshot", image: "expected-image", size: 10 })))
      const error = await Effect.runPromise(Effect.flip(stopHostedRuntime({
        ...identity, journal: store.journal, quiesce: Effect.void,
        checkpoint: () => Effect.fail(failure()),
        container: { running: Effect.succeed(true), inspect: () => Effect.succeed({ image: "different-image" }), signal: () => Effect.die("Unsafe signal after image change"), monitor: () => Effect.die("Unexpected monitor") },
      })))
      expect(error.code).toBe("checkpoint_required")
    }
    finally {
      store.close()
    }
  })
  it("retains its durable checkpoint after an ambiguous stop signal failure", async () => {
    const store = state()
    try {
      const error = await Effect.runPromise(Effect.flip(stopHostedRuntime({
        ...identity, journal: store.journal, quiesce: Effect.void,
        checkpoint: () => Effect.succeed({ kind: "pristine" as const, id: "confirmed-checkpoint" }),
        container: { running: Effect.succeed(true), inspect: () => Effect.die("Unconfirmed signal must fail"), signal: () => Effect.fail(new Error("Lost provider reply")), monitor: () => Effect.die("Unexpected monitor") },
      })))
      expect(error.code).toBe("stop_signal_failed")
      expect(JSON.parse((await Effect.runPromise(store.journal.get("terminal-stop/checkpoint/stop-operation")))!)).toMatchObject({ ...identity, id: "confirmed-checkpoint" })
      expect(await Effect.runPromise(store.journal.get("terminal-stop/receipt/stop-operation"))).toBeNull()
    }
    finally {
      store.close()
    }
  })
  it("refreshes a live retry after writes following an ambiguous signal failure", async () => {
    const store = state()
    let version = 1
    let stopped = false
    let failSignal = true
    const run = () =>
      stopHostedRuntime({
        ...identity,
        journal: store.journal,
        quiesce: Effect.void,
        checkpoint: () =>
          Effect.sync(() => ({
            kind: "snapshot" as const,
            id: "snapshot-" + version,
            image: "image",
            size: version,
          })),
        container: {
          running: Effect.sync(() => !stopped),
          inspect: () =>
            Effect.sync(() => (stopped ? null : { image: "image" })),
          signal: () =>
            failSignal
              ? Effect.fail(new Error("Injected lost signal"))
              : Effect.sync(() => {
                  stopped = true
                }),
          monitor: () => Effect.void,
        },
      })
    try {
      expect((await Effect.runPromise(Effect.flip(run()))).code).toBe(
        "stop_signal_failed",
      )
      version = 2
      failSignal = false
      expect((await Effect.runPromise(run())).checkpointId).toBe("snapshot-2")
      expect(
        JSON.parse(
          (await Effect.runPromise(
            store.journal.get(
              "terminal-stop/checkpoint/stop-operation/history/1",
            ),
          ))!,
        ).id,
      ).toBe("snapshot-1")
      version = 3
      expect((await Effect.runPromise(run())).checkpointId).toBe("snapshot-2")
    } finally {
      store.close()
    }
  })
  it("refuses an unavailable dirty guest without a recorded checkpoint", async () => {
    const store = state()
    try {
      const error = await Effect.runPromise(Effect.flip(stopHostedRuntime({
        ...identity, journal: store.journal, quiesce: Effect.void,
        checkpoint: () => Effect.fail(new HubTransportError({ code: "stop_checkpoint_missing", message: "Prior dirty guest is unavailable.", status: 503 })),
        container: { running: Effect.succeed(false), inspect: () => Effect.succeed(null), signal: () => Effect.die("Unexpected signal"), monitor: () => Effect.void },
      })))
      expect(error.code).toBe("stop_checkpoint_missing")
    }
    finally {
      store.close()
    }
  })
  it("persists an operation-bound absence proof under a wake fence without claiming a checkpoint", async () => {
    const store = state()
    let fenced = false
    let observations = 0
    const run = () =>
      stopHostedRuntime({
        ...identity,
        journal: store.journal,
        quiesce: Effect.sync(() => {
          fenced = true
        }),
        missingCheckpoint: Effect.succeed(true),
        checkpoint: () =>
          Effect.die("Absent started compute has no new checkpoint"),
        container: {
          running: Effect.sync(() => {
            expect(fenced).toBe(true)
            observations++
            return false
          }),
          inspect: () =>
            Effect.sync(() => {
              expect(fenced).toBe(true)
              observations++
              return null
            }),
          signal: () => Effect.die("Absent compute must not be signaled"),
          monitor: () => Effect.die("Absent compute must not be monitored"),
        },
      })
    try {
      const receipt = await Effect.runPromise(run())
      expect(observations).toBe(4)
      expect(receipt).toEqual({
        ...identity,
        outcome: "compute-absent",
        computeStopped: true,
        absenceVerified: true,
        checkpointAvailable: false,
      })
      expect(
        validComputeAbsentReceipt(
          receipt,
          identity.sandboxId,
          identity.operationId,
        ),
      ).toBe(true)
      expect(
        validStopOutcome(receipt, identity.sandboxId, identity.operationId),
      ).toBe(true)
      expect(
        validStopReceipt(receipt, identity.sandboxId, identity.operationId),
      ).toBe(false)
      expect(
        validStopOutcome(
          { ...receipt, checkpointKind: "pristine", checkpointId: "pretend" },
          identity.sandboxId,
          identity.operationId,
        ),
      ).toBe(false)
      expect(validStopOutcome(receipt, "foreign", identity.operationId)).toBe(
        false,
      )
      expect(validStopOutcome(receipt, identity.sandboxId, "foreign")).toBe(
        false,
      )
      expect(
        await Effect.runPromise(
          store.journal.get("terminal-stop/checkpoint/stop-operation"),
        ),
      ).toBeNull()
      expect(
        JSON.parse(
          (await Effect.runPromise(
            store.journal.get("terminal-stop/receipt/stop-operation"),
          ))!,
        ),
      ).toEqual(receipt)
      // Provider-object retry still observes absence; its receipt identity stays exact.
      expect(await Effect.runPromise(run())).toEqual(receipt)
      expect(observations).toBe(8)
    } finally {
      store.close()
    }
  })
  it.each(["absent", "live"] as const)("keeps the stop identity and receipt kind across two retries (initial compute %s)", async first => {
    // All 2 × 6² histories start with settled compute. A lost signal reply leaves
    // a durable capture but cannot publish it until a later successful stop.
    const retries = ["absent", "live", "capture-fails", "lost-reply", "other-sandbox", "other-operation"] as const
    const outcomes = {
      absent: {
        absent: "confirm",
        live: "stop_not_confirmed",
        "capture-fails": "stop_not_confirmed",
        "lost-reply": "stop_not_confirmed",
        "other-sandbox": "stop_identity_conflict",
        "other-operation": "stop_identity_conflict",
      },
      live: {
        absent: "confirm",
        live: "refresh",
        "capture-fails": "checkpoint_required",
        "lost-reply": "stop_signal_failed",
        "other-sandbox": "stop_identity_conflict",
        "other-operation": "stop_identity_conflict",
      },
    } as const
    const attempt = async (journal: StopJournal, event: typeof retries[number], tick: number) => {
      const request = {
        sandboxId: event === "other-sandbox" ? "other" : identity.sandboxId,
        operationId: event === "other-operation" ? "other" : identity.operationId,
      }
      let running = event !== "absent"
      const calls: string[] = []
      const result = await Effect.runPromise(stopHostedRuntime({
        ...request,
        journal,
        quiesce: Effect.sync(() => { calls.push("quiesce") }),
        certifyLiveStart: Effect.sync(() => { calls.push("certify-live") }).pipe(
          Effect.andThen(settleHostedLiveStart(journal, request.sandboxId)),
        ),
        certifyAbsentStart: Effect.sync(() => { calls.push("certify-absent") }).pipe(
          Effect.andThen(requireSettledHostedAbsence(journal, request.sandboxId, true)),
        ),
        // Retries must rely on the saved evidence even if this flag is no longer set.
        missingCheckpoint: Effect.succeed(tick === 0),
        checkpoint: () => Effect.suspend(() => {
          calls.push("checkpoint")
          if (event === "capture-fails") return Effect.fail(failure())
          return Effect.succeed({ kind: "snapshot" as const, id: `capture-${tick}`, image: "image", size: tick })
        }),
        container: {
          running: Effect.sync(() => running),
          inspect: () => Effect.sync(() => running ? { image: "image" } : null),
          signal: signal => Effect.suspend(() => {
            calls.push(`signal-${signal}`)
            running = false
            return event === "lost-reply" ? Effect.fail(new Error("Lost reply")) : Effect.void
          }),
          monitor: () => Effect.void,
        },
      }).pipe(Effect.match({ onFailure: e => e.code, onSuccess: receipt => receipt })))
      return { result, calls }
    }

    for (const second of retries) for (const third of retries) {
      const store = state()
      const trace = [first, second, third] as const
      const captures: number[] = []
      let published: number | undefined
      try {
        await Effect.runPromise(settleHostedLiveStart(store.journal, identity.sandboxId))
        for (const [tick, event] of trace.entries()) {
          const context = `${trace.join(" → ")} at ${tick}`
          const outcome = outcomes[first][event]
          const success = outcome === "refresh" || outcome === "confirm"
          const expectedCalls = outcome === "stop_identity_conflict" ? [] : ["quiesce"]
          if (outcome === "confirm") expectedCalls.push("certify-absent")
          if (outcome === "refresh" || outcome === "stop_signal_failed" || outcome === "checkpoint_required") {
            expectedCalls.push("certify-live", "checkpoint")
            if (outcome !== "checkpoint_required") {
              captures.push(tick)
              expectedCalls.push("signal-15")
            }
          }
          if (success) published = captures.at(-1)

          const { result, calls } = await attempt(store.journal, event, tick)
          const receipt = published === undefined
            ? { ...identity, outcome: "compute-absent", computeStopped: true, absenceVerified: true, checkpointAvailable: false }
            : { ...identity, checkpointKind: "snapshot", checkpointId: `capture-${published}`,
                checkpointImage: "image", checkpointSize: published, computeStopped: true }
          expect(result, context).toEqual(success ? receipt : outcome)
          expect(calls, context).toEqual(expectedCalls)
          const binding = await Effect.runPromise(store.journal.get("terminal-stop/lifecycle-identity"))
          expect(JSON.parse(binding!), context).toEqual({ version: 1, ...identity })
          const receipts = await Effect.runPromise(store.journal.list("terminal-stop/receipt/"))
          expect(receipts.map(row => [row.key, JSON.parse(row.value)]), context).toEqual([
            [`terminal-stop/receipt/${identity.operationId}`, receipt],
          ])
          const key = `terminal-stop/checkpoint/${identity.operationId}`
          const checkpoints = await Effect.runPromise(store.journal.list("terminal-stop/checkpoint/"))
          const actual = Object.fromEntries(checkpoints.map(row => [row.key, JSON.parse(row.value)]))
          expect(actual, context).toEqual(Object.fromEntries(captures.map((n, i) => [
            i === captures.length - 1 ? key : `${key}/history/${i + 1}`,
            { ...identity, kind: "snapshot", id: `capture-${n}`, image: "image", size: n, revision: i + 1 },
          ])))
        }
      } finally {
        store.close()
      }
    }
  })
  it("does not certify absence from contradictory, failed or changing provider observations", async () => {
    for (const scenario of [
      "present",
      "inspect-fails",
      "running-fails",
      "changed",
      "second-inspect-fails",
      "missing-metadata-fails",
    ] as const) {
      const store = state()
      let reads = 0
      let inspections = 0
      try {
        const error = await Effect.runPromise(
          Effect.flip(
            stopHostedRuntime({
              ...identity,
              journal: store.journal,
              quiesce: Effect.void,
              missingCheckpoint:
                scenario === "missing-metadata-fails"
                  ? Effect.fail(failure())
                  : Effect.succeed(true),
              checkpoint: () =>
                Effect.die("Ambiguous compute must not be checkpointed"),
              container: {
                running: Effect.suspend(() => {
                  reads++
                  return scenario === "running-fails"
                    ? Effect.fail(new Error("observation unavailable"))
                    : Effect.succeed(scenario === "changed" && reads > 1)
                }),
                inspect: () =>
                  Effect.suspend(() => {
                    inspections++
                    return scenario === "inspect-fails" ||
                      (scenario === "second-inspect-fails" && inspections > 1)
                      ? Effect.fail(new Error("observation unavailable"))
                      : Effect.succeed(
                          scenario === "present" ? { image: "present" } : null,
                        )
                  }),
                signal: () =>
                  Effect.die("No destructive action after ambiguity"),
                monitor: () => Effect.void,
              },
            }),
          ),
        )
        expect([
          "stop_observation_failed",
          "stop_not_confirmed",
          "checkpoint_required",
        ]).toContain(error.code)
        expect(
          await Effect.runPromise(
            store.journal.get("terminal-stop/receipt/stop-operation"),
          ),
        ).toBeNull()
        expect(
          await Effect.runPromise(
            store.journal.get("terminal-stop/checkpoint/stop-operation"),
          ),
        ).toBeNull()
      } finally {
        store.close()
      }
    }
  })
  it("never replaces a valid earlier checkpoint with absence or accepts corrupted/cross-owner proof", async () => {
    for (const proof of ["checkpoint", "null", "foreign-absence"] as const) {
      const store = state()
      try {
        if (proof === "checkpoint")
          await Effect.runPromise(
            store.journal.put(
              "terminal-stop/checkpoint/stop-operation",
              JSON.stringify({
                ...identity,
                kind: "snapshot",
                id: "saved",
                image: "image",
                size: 1,
              }),
            ),
          )
        if (proof === "null")
          await Effect.runPromise(
            store.journal.put(
              "terminal-stop/checkpoint/stop-operation",
              "null",
            ),
          )
        if (proof === "foreign-absence")
          await Effect.runPromise(
            store.journal.put(
              "terminal-stop/receipt/stop-operation",
              JSON.stringify({
                ...identity,
                sandboxId: "foreign",
                outcome: "compute-absent",
                computeStopped: true,
                absenceVerified: true,
                checkpointAvailable: false,
              }),
            ),
          )
        const program = stopHostedRuntime({
          ...identity,
          journal: store.journal,
          quiesce: Effect.void,
          missingCheckpoint: Effect.die(
            "Existing proof must not be reclassified as missing",
          ),
          checkpoint: () =>
            Effect.die("Absent guest must not refresh checkpoint"),
          container: {
            running: Effect.succeed(false),
            inspect: () => Effect.succeed(null),
            signal: () => Effect.die("No signal"),
            monitor: () => Effect.void,
          },
        })
        if (proof === "checkpoint")
          expect(await Effect.runPromise(program)).toMatchObject({
            checkpointKind: "snapshot",
            checkpointId: "saved",
          })
        else
          expect((await Effect.runPromise(Effect.flip(program))).code).toBe(
            proof === "null"
              ? "stop_checkpoint_invalid"
              : "stop_identity_conflict",
          )
      } finally {
        store.close()
      }
    }
  })
  it("allows sequential dirty-file checkpoint work beyond the previous 30-second lifecycle cap", async () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = state()
        let stopped = false
        let published = 0
        try {
          const work = stopHostedRuntime({
            ...identity,
            journal: store.journal,
            quiesce: Effect.void,
            checkpoint: () =>
              Effect.gen(function* () {
                // Three slow sequential uploads model the diagnosed dependency delay;
                // each must complete before publication and before any stop signal.
                for (let index = 0; index < 3; index++) {
                  yield* Effect.sleep(15000)
                  published++
                }
                return {
                  kind: "snapshot" as const,
                  id: "three-files",
                  image: "image",
                  size: 3,
                }
              }),
            container: {
              running: Effect.sync(() => !stopped),
              inspect: () =>
                Effect.sync(() => (stopped ? null : { image: "image" })),
              signal: () =>
                Effect.sync(() => {
                  expect(published).toBe(3)
                  stopped = true
                }),
              monitor: () => Effect.void,
            },
          })
          const fiber = yield* Effect.forkChild(work)
          yield* TestClock.adjust(45001)
          expect((yield* Fiber.join(fiber)).checkpointId).toBe("three-files")
        } finally {
          store.close()
        }
      }).pipe(Effect.provide(TestClock.layer())),
    ))
  it("stops a host-certified never-started sandbox without waking or signaling compute", async () => {
    const store = state()
    try {
      const receipt = await Effect.runPromise(stopHostedRuntime({
        ...identity, journal: store.journal, quiesce: Effect.void,
        checkpoint: running => { expect(running).toBe(false); return Effect.succeed({ kind: "pristine" as const, id: "never-started" }) },
        container: { running: Effect.succeed(false), inspect: () => Effect.succeed(null), signal: () => Effect.die("Never started compute must not be signaled"), monitor: () => Effect.die("Never started compute must not be monitored") },
      }))
      expect(receipt).toMatchObject({ ...identity, checkpointKind: "pristine", computeStopped: true })
    }
    finally {
      store.close()
    }
  })
  it("does not certify pristine state from inconsistent provider facts or wrong operation ownership", async () => {
    for (const foreign of [false, true]) {
      const store = state()
      try {
        if (foreign)
          await Effect.runPromise(store.journal.put("terminal-stop/checkpoint/stop-operation", JSON.stringify({ ...identity, sandboxId: "other", kind: "pristine", id: "wrong-owner" })))
        const error = await Effect.runPromise(Effect.flip(stopHostedRuntime({
          ...identity, journal: store.journal, quiesce: Effect.void,
          checkpoint: () => Effect.die("Cannot certify ambiguous or cross-owner compute"),
          container: { running: Effect.succeed(false), inspect: () => Effect.succeed({ image: "still-present" }), signal: () => Effect.die("Unexpected signal"), monitor: () => Effect.void },
        })))
        expect(error.code).toBe(foreign ? "stop_identity_conflict" : "stop_not_confirmed")
        expect(await Effect.runPromise(store.journal.get("terminal-stop/receipt/stop-operation"))).toBeNull()
      }
      finally {
        store.close()
      }
    }
  })
})
