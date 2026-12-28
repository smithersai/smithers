import { expect, it } from "@effect/vitest"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { TabChannel } from "../src/index.ts"
import * as Protocol from "../src/internal/Protocol.ts"
import * as Engines from "./fixtures/Engines.ts"
import { Steps } from "./fixtures/Flows.ts"

it.live("interrupts unanswered requests on scope close and ends runs normally", () =>
  Effect.gen(function*() {
    const name = Engines.name()
    const port = yield* Effect.flatMap(TabChannel.TabChannel, (channels) => channels.open(name)).pipe(
      Effect.provide(TabChannel.layer)
    )
    const inbox = yield* port.subscribe
    const scope = yield* Effect.acquireRelease(Scope.make(), (scope) => Scope.close(scope, Exit.void))
    const engine = yield* Engines.tab(name).pipe(Scope.provide(scope))
    const cancelled = yield* Effect.forkChild(Stream.runDrain(engine.runs()))
    expect(Protocol.decode(yield* Queue.take(inbox))?._tag).toBe("List")
    yield* Fiber.interrupt(cancelled)
    const interrupted = yield* Fiber.await(cancelled)
    expect(Exit.isFailure(interrupted) && Cause.hasInterruptsOnly(interrupted.cause)).toBe(true)

    const read = yield* Effect.forkChild(engine.list())
    const poll = yield* Effect.forkChild(engine.result(Steps, "pending"))
    const watcher = yield* Effect.forkChild(engine.unavailable)
    const runs = yield* Effect.forkChild(Stream.runDrain(engine.runs()))
    // The observer sees every post but never acts as a leader.
    const posted = yield* Effect.forEach([1, 2, 3], () => Effect.map(Queue.take(inbox), Protocol.decode))
    expect(posted.map((message) => message?._tag).sort()).toEqual(["List", "List", "Poll"])
    yield* Scope.close(scope, Exit.void)
    const late = yield* Effect.forkChild(engine.list())
    for (const fiber of [read, poll, watcher, late] as Array<Fiber.Fiber<unknown, unknown>>) {
      const done = yield* Fiber.await(fiber).pipe(Effect.timeoutOption("1 second"))
      expect(done._tag === "Some" && Exit.isFailure(done.value) && Cause.hasInterruptsOnly(done.value.cause)).toBe(true)
    }
    expect(yield* Fiber.await(runs).pipe(Effect.timeoutOption("1 second"))).toMatchObject({
      _tag: "Some",
      value: Exit.void
    })
  }).pipe(Effect.scoped))
