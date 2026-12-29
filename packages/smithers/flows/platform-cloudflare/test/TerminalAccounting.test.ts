/** Zmux output order, refused `ready` sends, and input counts across a lease change. */
import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Metric, Sink, Stream } from "effect"
import { ContainerTerminal } from "../src/index.ts"
import * as ZmuxTerminalBridge from "../src/ZmuxTerminalBridge.ts"

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const line = (frame: unknown) => JSON.stringify(frame) + "\n"
const ready = line({ type: "ready", exited: false })
const name = "00000000-0000-4000-8000-000000000001"

const makeSocket = (send: () => void) => {
  const listeners = new Map<string, (event: ContainerTerminal.SocketEvent) => void>()
  const socket: ContainerTerminal.Socket = {
    send,
    close: () => {},
    addEventListener: (type, listener) => {
      listeners.set(type, listener)
    },
    removeEventListener: (type) => {
      listeners.delete(type)
    }
  }
  return { socket, emit: (type: string, data?: unknown) => listeners.get(type)?.({ type, data }) }
}

const makeContainer = (
  stdin: ContainerTerminal.Process["stdin"],
  stdout: Stream.Stream<Uint8Array>
): ContainerTerminal.Container => ({
  exec: () =>
    Effect.succeed({
      stdin,
      stdout,
      exitCode: Effect.succeed(0),
      kill: () => Effect.void,
      resize: () => Effect.void
    })
})

describe("zmux output", () => {
  const frames = [
    ready,
    line({ type: "output", data: btoa("x") }),
    line({ type: "error", code: "daemon_disconnected" })
  ]
  for (const [label, chunks] of [["split", frames], ["coalesced", [frames.join("")]]] as const) {
    it.live(`delivers output before a ${label} error`, () =>
      Effect.gen(function*() {
        const received: Array<string> = []
        const failure = yield* ZmuxTerminalBridge.output(
          Stream.fromIterable(chunks.map((chunk) => encoder.encode(chunk)))
        ).pipe(
          Stream.runForEach((bytes) =>
            Effect.sync(() => {
              received.push(decoder.decode(bytes))
            })
          ),
          Effect.flip
        )
        expect(received).toEqual(["x"])
        expect(failure.code).toBe("daemon_disconnected")
      }))
  }
})

describe("terminal attach", () => {
  it.live("reports a refused zmux ready as the viewer closing", () =>
    Effect.gen(function*() {
      const failures = Metric.value(
        Metric.withAttributes(ContainerTerminal.guestFailures, { code: "invalid_frame" })
      )
      const before = yield* failures
      const { socket } = makeSocket(() => {
        throw new Error("socket closed")
      })
      const stdout = Stream.concat(Stream.make(encoder.encode(ready)), Stream.never)
      const report = yield* ContainerTerminal.attach(makeContainer(Sink.drain, stdout), socket, {
        backend: "zmux",
        name,
        user: "1000:2000",
        access: "read",
        cols: 80,
        rows: 24
      })
      expect(report).toEqual({ outcome: "closed", closeCode: null, bytes: { in: 0, out: 0, dropped: 0 } })
      expect(yield* failures).toEqual(before)
    }))

  // The first stdin write stalls: tmux's is "first", zmux's is the mode frame, which leaves "first" queued.
  for (
    const [backend, bytes] of [
      ["tmux", { in: 10, out: 0, dropped: 5 }],
      ["zmux", { in: 5, out: 0, dropped: 10 }]
    ] as const
  ) {
    it.live(`counts revoked queued ${backend} input as dropped only`, () =>
      Effect.scoped(Effect.gen(function*() {
        const attached = yield* Deferred.make<void>()
        const stalled = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        const queued = yield* Deferred.make<void>()
        const resumed = yield* Deferred.make<void>()
        const last = backend === "zmux" ? btoa("third") : "third"
        const stdin = Sink.forEach((chunk: Uint8Array) =>
          Effect.gen(function*() {
            if (decoder.decode(chunk).includes(last)) yield* Deferred.succeed(resumed, undefined)
            yield* Deferred.succeed(stalled, undefined)
            yield* Deferred.await(release)
          })
        )
        const stdout = backend === "zmux"
          ? Stream.concat(Stream.make(encoder.encode(ready)), Stream.never)
          : Stream.never
        const { emit, socket } = makeSocket(() => {
          Deferred.doneUnsafe(attached, Effect.void)
        })
        let token = "lease-1"
        const fiber = yield* Effect.forkScoped(ContainerTerminal.attach(makeContainer(stdin, stdout), socket, {
          backend,
          name,
          user: "1000:2000",
          access: "write",
          cols: 80,
          rows: 24,
          inputToken: () => token
        }))
        yield* Deferred.await(attached)
        emit("message", encoder.encode("first"))
        yield* Deferred.await(stalled)
        emit("message", JSON.stringify({ type: "resize", cols: 100, rows: 30 }))
        // Frames are handled in order, so reading this one proves the earlier ones were queued.
        emit("message", {
          size: 5,
          arrayBuffer: () => {
            Deferred.doneUnsafe(queued, Effect.void)
            return Promise.resolve(encoder.encode("again").slice().buffer)
          }
        })
        yield* Deferred.await(queued)
        token = "lease-2"
        yield* Deferred.succeed(release, undefined)
        emit("message", encoder.encode("third"))
        yield* Deferred.await(resumed)
        emit("close")
        expect(yield* Fiber.join(fiber)).toEqual({ outcome: "closed", closeCode: null, bytes })
      })))
  }
})
