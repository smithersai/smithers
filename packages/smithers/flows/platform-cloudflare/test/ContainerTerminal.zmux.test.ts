import { describe, expect, it } from "@effect/vitest"
import { TerminalProtocol } from "@smthrs/sandbox"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"
import { ContainerTerminal } from "../src/index.ts"
import * as Zmux from "../src/ZmuxTerminal.ts"
import * as Guest from "../src/ZmuxTerminalBridge.ts"
import * as MemoryContainer from "./fixtures/MemoryContainer.ts"
const name = "00000000-0000-4000-8000-000000000001"
const bytes = (s: string) => new TextEncoder().encode(s)
const text = (b: Uint8Array) => new TextDecoder().decode(b)
describe("private zmux guest transport", () => {
  it.effect("keeps observer native readonly, changes authority before raw input, uses pipes, streams/replays without newline", () =>
    Effect.gen(function*() {
      const provider = MemoryContainer.make((argv) =>
        argv[0] === "/usr/local/bin/smithers-terminal-attach" ? "interactive" : 0
      )
      const viewer = MemoryContainer.socket()
      let token: unknown = undefined
      let notify = () => {}
      const fiber = yield* Effect.forkChild(
        ContainerTerminal.attach(provider.container, viewer.socket, {
          backend: "zmux",
          name,
          user: "1000:1000",
          cols: 107,
          rows: 31,
          access: "read",
          inputToken: () => token,
          onInputTokenChange: (listener) => {
            notify = listener
            return () => {
              notify = () => {}
            }
          }
        })
      )
      const process = yield* provider.started
      expect(process.argv).toEqual(["/usr/local/bin/smithers-terminal-attach", name, "107", "31"])
      expect(process.options).toMatchObject({ stdin: "pipe", stdout: "pipe", stderr: "ignore", user: "1000:1000" })
      expect(process.options?.pty).toBeUndefined()
      yield* process.write(bytes("{\"type\":\"ready\",\"exited\":false}\n"))
      yield* viewer.next // Only the actual guest attachment makes it ready.
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "mode", write: false })
      viewer.emit("message", bytes("forbidden"))
      token = {}
      notify()
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "mode", write: true })
      viewer.emit("message", bytes("partial"))
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "input", data: btoa("partial") })
      yield* process.write(bytes("{\"type\":\"output\",\"data\":\"cHJvbXB0PiA=\"}\n"))
      expect(text((yield* viewer.next) as Uint8Array)).toBe("prompt> ")
      token = undefined
      notify()
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "mode", write: false })
      yield* process.write(bytes("{\"type\":\"ended\"}\n"))
      yield* process.exit(0)
      expect((yield* Fiber.join(fiber)).outcome).toBe("ended")
      expect(viewer.listenerCount()).toBe(0)
    }))
  it.effect("revokes queued keystrokes before a delayed stdin write and serializes native resize", () =>
    Effect.gen(function*() {
      const hold = yield* Deferred.make<void>()
      const provider = MemoryContainer.make(() => "interactive", { holdStdin: hold })
      const viewer = MemoryContainer.socket()
      let token: unknown = {}
      let notify = () => {}
      const fiber = yield* Effect.forkChild(
        ContainerTerminal.attach(provider.container, viewer.socket, {
          backend: "zmux",
          name,
          user: "1000:1000",
          cols: 80,
          rows: 24,
          access: "write",
          inputToken: () => token,
          onInputTokenChange: (listener) => {
            notify = listener
            return () => {
              notify = () => {}
            }
          }
        })
      )
      const process = yield* provider.started
      yield* process.write(bytes("{\"type\":\"ready\",\"exited\":false}\n"))
      yield* viewer.next
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "mode", write: true })
      viewer.emit("message", bytes("stale"))
      yield* Effect.yieldNow
      token = undefined
      notify()
      yield* Deferred.succeed(hold, undefined)
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "mode", write: false })
      token = {}
      notify()
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "mode", write: true })
      viewer.emit("message", bytes("fresh"))
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "input", data: btoa("fresh") })
      viewer.emit("message", TerminalProtocol.encodeResize(107, 31))
      expect(JSON.parse(text(yield* process.typed))).toEqual({ type: "resize", cols: 107, rows: 31 })
      expect(process.resizes).toEqual([])
      viewer.emit("close")
      const report = yield* Fiber.join(fiber)
      expect(report.outcome).toBe("closed")
      expect(report.bytes.dropped).toBeGreaterThanOrEqual(5)
      expect(process.kills).toEqual([9])
    }))
  it.effect("bounds both a provider start that never settles and a guest that never becomes ready", () =>
    Effect.gen(function*() {
      const hold = yield* Deferred.make<void>()
      for (const stalledStart of [true, false]) {
        const provider = MemoryContainer.make(() => "interactive", stalledStart ? { hold } : {})
        const viewer = MemoryContainer.socket()
        const fiber = yield* Effect.forkChild(
          ContainerTerminal.attach(provider.container, viewer.socket, {
            backend: "zmux",
            name,
            user: "1000:1000",
            cols: 80,
            rows: 24,
            access: "read",
            readyTimeoutMs: 10
          })
        )
        yield* provider.entered
        yield* TestClock.adjust(11)
        expect((yield* Fiber.join(fiber)).outcome).toBe("failed")
        expect(viewer.closeCalls).toEqual([{ code: 1011, reason: "terminal_ready_timeout" }])
        expect(viewer.listenerCount()).toBe(0)
      }
    }))
  it.effect("never announces ready on a guest failure before attachment", () =>
    Effect.gen(function*() {
      const provider = MemoryContainer.make(() => "interactive")
      const viewer = MemoryContainer.socket()
      const sent: unknown[] = []
      const socket = {
        ...viewer.socket,
        send: (message: unknown) => {
          sent.push(message)
        }
      }
      const fiber = yield* Effect.forkChild(
        ContainerTerminal.attach(provider.container, socket, {
          backend: "zmux",
          name,
          user: "1000:1000",
          cols: 80,
          rows: 24,
          access: "read"
        })
      )
      const process = yield* provider.started
      expect(sent).toEqual([])
      yield* process.write(bytes("{\"type\":\"error\",\"code\":\"output_gap\"}\n"))
      expect((yield* Fiber.join(fiber)).outcome).toBe("failed")
      expect(sent).toEqual([])
      expect(viewer.closeCalls).toEqual([{ code: 1011, reason: "output_gap" }])
    }))
  it.effect("replays an exited pane without announcing a live connection or respawning it", () =>
    Effect.gen(function*() {
      const provider = MemoryContainer.make(() => "interactive")
      const viewer = MemoryContainer.socket()
      const sent: Array<string | Uint8Array> = []
      const socket = {
        ...viewer.socket,
        send: (message: string | ArrayBuffer | Uint8Array) => {
          sent.push(typeof message === "string" ? message : new Uint8Array(message))
        }
      }
      const fiber = yield* Effect.forkChild(
        ContainerTerminal.attach(provider.container, socket, {
          backend: "zmux",
          name,
          user: "1000:1000",
          cols: 80,
          rows: 24,
          access: "write"
        })
      )
      const process = yield* provider.started
      yield* process.write(
        bytes(
          "{\"type\":\"ready\",\"exited\":true}\n{\"type\":\"output\",\"data\":\"cmV0YWluZWQ=\"}\n{\"type\":\"ended\"}\n"
        )
      )
      yield* process.exit(0)
      expect((yield* Fiber.join(fiber)).outcome).toBe("ended")
      expect(sent.filter((frame) => typeof frame === "string").map((frame) => JSON.parse(frame as string))).toEqual([{
        type: "ended",
        reason: "closed"
      }])
      expect(sent.filter((frame) => frame instanceof Uint8Array).map((frame) => text(frame as Uint8Array))).toEqual([
        "retained"
      ])
      expect(provider.commands).toHaveLength(1)
    }))
  it.effect("parses split frames and rejects oversized, malformed and incomplete private output without retaining payload", () =>
    Effect.gen(function*() {
      const chunks = Stream.make(
        bytes("{\"type\":\"rea"),
        bytes("dy\",\"exited\":true}\n{\"type\":\"output\",\"data\":\"4piD\"}\n{\"type\":\"ended\"}\n")
      )
      expect(Array.from(yield* Stream.runCollect(Guest.output(chunks))).map(text)).toEqual(["☃"])
      for (
        const payload of [
          "{\"type\":\"ready\",\"exited\":false}\nSECRET",
          "x".repeat(128 * 1024 + 1),
          "{\"type\":\"ready\",\"exited\":false}\n"
        ]
      ) {
        const failure = yield* Effect.flip(Stream.runDrain(Guest.output(Stream.make(bytes(payload)))))
        expect(failure._tag).toBe("ZmuxBridgeFailure")
        expect(JSON.stringify(failure)).not.toContain("SECRET")
      }
    }))
  it.effect("creates only missing named zmux sessions and preserves a raced creation", () =>
    Effect.gen(function*() {
      for (const shell of [undefined, "/usr/local/bin/smithers-terminal-shell"]) {
        const provider = MemoryContainer.make((argv) => argv[2] === "screen" ? 1 : 0)
        expect(
          yield* ContainerTerminal.ensureSession(provider.container, {
            backend: "zmux",
            name,
            user: "1000:1000",
            cwd: "/workspace",
            ...(shell ? { shell } : {})
          })
        ).toBe("created")
        expect(provider.commands.map((command) => command.argv)).toEqual([
          Zmux.probe(name),
          Zmux.create(name, "/workspace", shell)
        ])
      }
      let probes = 0
      const raced = MemoryContainer.make((argv) => argv[2] === "screen" ? (++probes === 1 ? 1 : 0) : 1)
      expect(
        yield* ContainerTerminal.ensureSession(raced.container, {
          backend: "zmux",
          name,
          user: "1000:1000",
          cwd: "/workspace"
        })
      ).toBe("existing")
      expect(Zmux.attach(name)).toEqual(["/usr/local/bin/smithers-terminal-attach", name, "120", "36"])
      const existing = MemoryContainer.make(() => 0)
      expect(
        yield* ContainerTerminal.ensureSession(existing.container, {
          backend: "zmux",
          name,
          user: "1000:1000",
          cwd: "/workspace"
        })
      ).toBe("existing")
      expect(existing.commands).toHaveLength(1)
    }))
  it.effect("refuses shell injection and invalid readiness budgets before provider execution", () =>
    Effect.gen(function*() {
      for (const shell of ["bash", "/bin/bash -c", "/bin/../bin/bash", "/bin/./bash"]) {
        const provider = MemoryContainer.make(() => 0)
        const error = yield* Effect.flip(
          ContainerTerminal.ensureSession(provider.container, {
            backend: "zmux",
            name,
            user: "1000:1000",
            cwd: "/workspace",
            shell
          })
        )
        expect(error._tag).toBe("@smthrs/platform-cloudflare/InvalidSession")
        expect(provider.commands).toEqual([])
      }
      for (const readyTimeoutMs of [0, -1, 1.5, Infinity]) {
        const provider = MemoryContainer.make(() => "interactive")
        const viewer = MemoryContainer.socket()
        expect(
          (yield* ContainerTerminal.attach(provider.container, viewer.socket, {
            backend: "zmux",
            name,
            user: "1000:1000",
            cols: 80,
            rows: 24,
            access: "read",
            readyTimeoutMs
          })).outcome
        ).toBe("unsupported")
        expect(provider.commands).toEqual([])
      }
    }))
  it.effect("rejects invalid framing, enforces both decoded and encoded size limits and sanitizes unknown guest errors", () =>
    Effect.gen(function*() {
      const ready = "{\"type\":\"ready\",\"exited\":false}\n"
      const cases = [
        ["x".repeat(128 * 1024 + 1) + "\n", "invalid_frame"],
        ["{not-json\n", "invalid_frame"],
        ["null\n", "invalid_frame"],
        [ready + "{\"type\":\"output\",\"data\":\"!!!\"}\n", "invalid_frame"],
        [ready + JSON.stringify({ type: "output", data: btoa("x".repeat(65537)) }) + "\n", "invalid_frame"],
        [ready + "{\"type\":\"unknown\"}\n", "invalid_frame"],
        ["{\"type\":\"error\",\"code\":\"PRIVATE-CONTENT\"}\n", "terminal_transport_failed"],
        ["{\"type\":\"error\",\"code\":42}\n", "terminal_transport_failed"]
      ] as const
      for (const [payload, code] of cases) {
        const error = yield* Effect.flip(Stream.runDrain(Guest.output(Stream.make(bytes(payload)))))
        expect(error.code).toBe(code)
        expect(JSON.stringify(error)).not.toContain("PRIVATE-CONTENT")
      }
      const payload = ready + JSON.stringify({ type: "output", data: btoa("x".repeat(65536)) }) +
        "\n{\"type\":\"ended\"}\n"
      expect((yield* Stream.runCollect(Guest.output(Stream.make(bytes(payload)))))[0]?.length).toBe(65536)
    }))
  it.effect("maps provider stdout failures to sanitized guest failure and drops revoked ordinary input", () =>
    Effect.gen(function*() {
      const provider = MemoryContainer.make(() => "interactive")
      const viewer = MemoryContainer.socket()
      const fiber = yield* Effect.forkChild(
        ContainerTerminal.attach(provider.container, viewer.socket, {
          backend: "zmux",
          name,
          user: "1000:1000",
          cols: 80,
          rows: 24,
          access: "read"
        })
      )
      const process = yield* provider.started
      yield* process.breakOutput
      expect((yield* Fiber.join(fiber)).outcome).toBe("failed")
      expect(viewer.closeCalls).toEqual([{ code: 1011, reason: "terminal_transport_failed" }])
    }))
  it.effect("bounds authority-mode notifications while guest stdin remains blocked", () =>
    Effect.gen(function*() {
      const hold = yield* Deferred.make<void>()
      const provider = MemoryContainer.make(() => "interactive", { holdStdin: hold })
      const viewer = MemoryContainer.socket()
      let notify = () => {}
      const fiber = yield* Effect.forkChild(ContainerTerminal.attach(provider.container, viewer.socket, {
        backend: "zmux",
        name,
        user: "1000:1000",
        cols: 80,
        rows: 24,
        access: "read",
        onInputTokenChange: (listener) => {
          notify = listener
          return () => {}
        }
      }))
      const process = yield* provider.started
      yield* process.write(bytes("{\"type\":\"ready\",\"exited\":false}\n"))
      yield* viewer.next
      yield* process.typed
      for (let index = 0; index < 16 * TerminalProtocol.maxFrameBytes / 64 + 1; index++) {
        notify()
      }
      expect((yield* Fiber.join(fiber)).outcome).toBe("failed")
      expect(viewer.closeCalls).toEqual([{ code: 1011, reason: "Terminal input buffer full" }])
      expect(viewer.listenerCount()).toBe(0)
    }))
  it.effect("retains custom tmux shell compatibility and reports unconfirmed provider cleanup", () =>
    Effect.gen(function*() {
      const provider = MemoryContainer.make((argv) => argv[1] === "has-session" ? 1 : 0)
      expect(
        yield* ContainerTerminal.ensureSession(provider.container, {
          name,
          user: "1000:1000",
          cwd: "/workspace",
          shell: "/bin/bash"
        })
      ).toBe("created")
      expect(provider.commands[1]?.argv).toEqual([
        "tmux",
        "new-session",
        "-d",
        "-s",
        name,
        "-c",
        "/workspace",
        "/bin/bash"
      ])
      const failing = MemoryContainer.make(() => "interactive")
      const viewer = MemoryContainer.socket()
      const container = {
        exec: (...args: Parameters<typeof failing.container.exec>) =>
          failing.container.exec(...args).pipe(
            Effect.map((process) => ({
              ...process,
              kill: () => Effect.void,
              exitCode: Effect.fail(new MemoryContainer.ContainerFailure({ message: "Injected unconfirmed exit" }))
            }))
          )
      }
      const fiber = yield* Effect.forkChild(
        ContainerTerminal.attach(container, viewer.socket, {
          name,
          user: "1000:1000",
          cols: 80,
          rows: 24,
          access: "read"
        })
      )
      yield* failing.started
      yield* viewer.next
      viewer.emit("close")
      expect((yield* Fiber.join(fiber)).outcome).toBe("closed")
      expect(viewer.listenerCount()).toBe(0)
    }))
})
