import { Deferred, Effect, Layer, Sink, Stream } from "effect"
import * as Spawner from "effect/process/ChildProcessSpawner"
import { describe, expect, it } from "vitest"
import { type Config, empty, type Tree } from "../src/Basic.ts"
import * as CommandCi from "../src/CommandCi.ts"
import * as Driver from "../src/Driver.ts"
import type { Repository } from "../src/JjRepository.ts"
import { Ci, Endings, Fixer, Inbox, Target, Unavailable } from "../src/Services.ts"

const config: Config = { required: [1, 2], maxAttempts: 1, maxBatch: 1, maxRuns: 1, window: 5, defaultDuration: 60 }

const started = Driver.advance(config, empty, [{ _tag: "enqueue", id: 7, priority: 0 }]).state
const resumed: Driver.Position = {
  state: Driver.advance(config, started, [{ _tag: "result", run: 0, check: 1, verdict: "pass", duration: 3 }]).state,
  cursor: 0,
  closed: false,
  ended: [],
  settled: 0
}

const repository: Repository = {
  register: () => Effect.void,
  settle: () => Effect.void,
  tip: Effect.succeed([]),
  candidate: () => Effect.succeed({ _tag: "built", commit: "candidate" }),
  advance: () => Effect.void
}

const options = { repository, poll: "1 millis" as const, command: () => ({ command: "check", args: [] }) }

const processLayer = (output: string, ready: Effect.Effect<void> = Effect.void) => {
  const stdout = Stream.make(new TextEncoder().encode(output))
  const handle = Spawner.makeHandle({
    pid: Spawner.ProcessId(1),
    exitCode: Effect.succeed(Spawner.ExitCode(0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    stdout,
    stderr: Stream.empty,
    all: stdout,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void)
  })
  return Layer.succeed(Spawner.ChildProcessSpawner, Spawner.make(() => Effect.as(ready, handle)))
}

// Only CI can wake the driver. The next round sees the tree the driver pushed.
const host = () => {
  let tip: Tree = []
  return Layer.mergeAll(
    Layer.succeed(Inbox, { since: () => Effect.succeed([]), wait: () => Effect.never }),
    Layer.succeed(Fixer, {
      reconcile: () => Effect.void,
      answer: () => Effect.succeed(undefined),
      wait: () => Effect.never
    }),
    Layer.succeed(Endings, { record: () => Effect.void }),
    Layer.succeed(Target, {
      settle: () => Effect.void,
      tip: Effect.sync(() => tip),
      advance: (_, to) =>
        Effect.sync(() => {
          tip = to
        }),
      wait: () => Effect.never
    })
  )
}

describe("CI progress", () => {
  it.each(["layer", "streamed"] as const)("wakes after restart with %s and lands the completed tree", async (mode) => {
    const ready = await Effect.runPromise(Deferred.make<void>())
    const ci = CommandCi[mode](options).pipe(Layer.provide(processLayer("2 pass\n", Deferred.await(ready))))
    const waits: Array<number> = []
    const outcome = await Effect.runPromise(
      Effect.gen(function*() {
        const service = yield* Ci
        const pushing = yield* Driver.round(config, resumed).pipe(Effect.provideService(Ci, {
          ...service,
          wait: (seen) => {
            waits.push(...seen.map((entry) => entry.finished))
            return Effect.andThen(Deferred.succeed(ready, undefined), service.wait(seen))
          }
        }))
        return yield* Driver.round(config, pushing)
      }).pipe(Effect.provide(Layer.merge(host(), ci)), Effect.timeout("2 seconds"))
    )
    expect(waits).toEqual([0])
    expect(outcome.ended).toMatchObject([{
      id: 7,
      status: { _tag: "merged" },
      landing: { results: [{ check: 1, verdict: "pass" }, { check: 2, verdict: "pass" }] }
    }])
  })

  it("uses only results shared by CI and the saved position as its wait threshold", async () => {
    const waits: Array<number> = []
    const service = Ci.of({
      reconcile: () => Effect.void,
      progress: () => Effect.succeed({ _tag: "running", finished: [{ check: 1, verdict: "pass", duration: 3 }] }),
      wait: (seen) =>
        Effect.sync(() => {
          waits.push(...seen.map((entry) => entry.finished))
        })
    })
    const wait = (progress: Ci["Service"]["progress"]) =>
      Effect.runPromise(
        Driver.waitForNews(config, resumed, []).pipe(
          Effect.provideService(Ci, { ...service, progress }),
          Effect.provide(host())
        )
      )
    await wait(service.progress)
    expect(waits).toEqual([1])
    // If news arrives between gather and wait, gather again immediately.
    await wait(() => Effect.succeed({ _tag: "running", finished: [{ check: 2, verdict: "pass", duration: 5 }] }))
    await wait(() => Effect.succeed({ _tag: "lost" }))
    await wait(() => Effect.fail(new Unavailable({ service: "ci", detail: "offline" })))
    expect(waits).toEqual([1])
  })

  it("rounds streamed decimal seconds and ignores invalid durations without losing verdicts", async () => {
    const output = ["1 fail 0.1.2", "2 pass " + "9".repeat(400), "1 pass 12.5", "2 fail 0.4", "1 fail 1"].join("\n")
    const ci = CommandCi.streamed(options).pipe(Layer.provide(processLayer(output)))
    const progress = await Effect.runPromise(
      Effect.gen(function*() {
        const service = yield* Ci
        yield* service.reconcile(Driver.commands(config, started).jobs)
        yield* service.wait([{ run: 0, finished: 1 }])
        return yield* service.progress(0)
      }).pipe(Effect.provide(ci), Effect.timeout("2 seconds"))
    )
    expect(progress).toEqual({
      _tag: "running",
      finished: [{ check: 1, verdict: "pass", duration: 13 }, { check: 2, verdict: "fail", duration: 0 }]
    })
  })
})
