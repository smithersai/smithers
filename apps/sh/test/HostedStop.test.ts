import { DatabaseSync } from "node:sqlite"
import { Effect, Fiber } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { describe, expect, it } from "vitest"
import { HubTransportError } from "../src/protocol/Errors.ts"
import { stopHostedRuntime, type StopJournal } from "../worker/HostedStop.ts"
// Fault injection covers destructive-operation ordering; the real provider's
// snapshot/stop/restore runs in HostedTerminalBrowser.test.ts.
const state = () => {
  const database = new DatabaseSync(":memory:")
  database.exec("CREATE TABLE state (k TEXT PRIMARY KEY, v TEXT NOT NULL)")
  const journal: StopJournal = {
    get: key => Effect.sync(() => (database.prepare("SELECT v FROM state WHERE k = ?").get(key)?.v as string | undefined) ?? null),
    put: (key, value) => Effect.sync(() => { database.prepare("INSERT INTO state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(key, value) }),
  }
  return { journal, close: () => database.close() }
}
const identity = { sandboxId: "sandbox", operationId: "stop-operation" }
const failure = () => new HubTransportError({ code: "checkpoint_required", message: "Checkpoint unavailable.", status: 503 })
describe("stop safety under failed host services", () => {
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
    const run = () => stopHostedRuntime({
      ...identity, journal: store.journal, quiesce: Effect.void,
      checkpoint: () => Effect.sync(() => ({ kind: "snapshot" as const, id: "snapshot-" + version, image: "image", size: version })),
      container: {
        running: Effect.sync(() => !stopped), inspect: () => Effect.sync(() => stopped ? null : { image: "image" }),
        signal: () => failSignal ? Effect.fail(new Error("Injected lost signal")) : Effect.sync(() => { stopped = true }), monitor: () => Effect.void,
      },
    })
    try {
      expect((await Effect.runPromise(Effect.flip(run()))).code).toBe("stop_signal_failed")
      version = 2
      failSignal = false
      expect((await Effect.runPromise(run())).checkpointId).toBe("snapshot-2")
      expect(JSON.parse((await Effect.runPromise(store.journal.get("terminal-stop/checkpoint/stop-operation/history/1")))!).id).toBe("snapshot-1")
      version = 3
      expect((await Effect.runPromise(run())).checkpointId).toBe("snapshot-2")
    }
    finally {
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
  it("allows sequential dirty-file checkpoint work beyond the previous 30-second lifecycle cap", async () => Effect.runPromise(Effect.gen(function* () {
    const store = state()
    let stopped = false
    let published = 0
    try {
      const work = stopHostedRuntime({
        ...identity, journal: store.journal, quiesce: Effect.void,
        checkpoint: () => Effect.gen(function* () {
          // Three slow sequential uploads model the diagnosed dependency delay;
          // each must complete before publication and before any stop signal.
          for (let index = 0; index < 3; index++) {
            yield* Effect.sleep(15000)
            published++
          }
          return { kind: "snapshot" as const, id: "three-files", image: "image", size: 3 }
        }),
        container: {
          running: Effect.sync(() => !stopped), inspect: () => Effect.sync(() => stopped ? null : { image: "image" }),
          signal: () => Effect.sync(() => { expect(published).toBe(3); stopped = true }), monitor: () => Effect.void,
        },
      })
      const fiber = yield* Effect.forkChild(work)
      yield* TestClock.adjust(45001)
      expect((yield* Fiber.join(fiber)).checkpointId).toBe("three-files")
    }
    finally {
      store.close()
    }
  }).pipe(Effect.provide(TestClock.layer()))))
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
