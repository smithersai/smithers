import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import * as ContainerRecording from "../src/ContainerRecording.ts"

const decode = (chunk: Uint8Array) => new TextDecoder().decode(chunk)

const stream = (text: string | undefined) =>
  text === undefined ? undefined : Stream.make(new TextEncoder().encode(text))

class LiveBox implements ContainerRecording.Container {
  label = "box"
  readonly #state = "monitored"
  readonly #stdout: string | undefined
  readonly #stderr: string | undefined
  readonly running = Effect.succeed(true)
  readonly start = () => Effect.void
  readonly setInactivityTimeout = () => Effect.void
  readonly interceptOutboundHttp = () => Effect.void
  readonly interceptAllOutboundHttp = () => Effect.void
  readonly interceptOutboundHttps = () => Effect.void
  readonly snapshotContainer = () => Effect.void
  readonly destroy = () => Effect.void
  readonly exec = (_argv: Array<string>, _options: ContainerRecording.ExecOptions) =>
    Effect.succeed({
      stdin: undefined,
      stdout: stream(this.#stdout),
      stderr: stream(this.#stderr),
      exitCode: Effect.succeed(0)
    })
  constructor(stdout?: string, stderr?: string) {
    this.#stdout = stdout
    this.#stderr = stderr
  }
  monitor(): string {
    return this.#state
  }
}

const read = (
  output: Stream.Stream<Uint8Array, unknown> | undefined
): Effect.Effect<string | undefined, unknown> =>
  output === undefined
    ? Effect.succeed(undefined)
    : Effect.map(Stream.runCollect(output), (chunks) => chunks.map(decode).join(""))

const run = (box: ContainerRecording.Container) =>
  Effect.scoped(Effect.gen(function*() {
    const process = yield* box.exec(["echo", "hi"], {})
    const stdout = yield* read(process.stdout)
    const stderr = yield* read(process.stderr)
    const exitCode = yield* process.exitCode
    return { stdout, stderr, exitCode }
  }))

const roundTrip = (live: LiveBox) =>
  Effect.gen(function*() {
    const recorded = ContainerRecording.record(live)
    yield* run(recorded.container)
    const text = yield* ContainerRecording.encode({ calls: recorded.calls() })
    const recording = ContainerRecording.decode(text)
    return {
      recording,
      replayed: yield* run(ContainerRecording.replay<ContainerRecording.Container>(recording).container)
    }
  })

describe("a recorded live handle", () => {
  it("runs an unrecorded method that reads a private field", () => {
    expect(ContainerRecording.record(new LiveBox()).container.monitor()).toBe("monitored")
  })

  it("records through a frozen handle", async () => {
    const live = Object.freeze(new LiveBox())
    const { calls, container } = ContainerRecording.record(live)
    await Effect.runPromise(Effect.andThen(container.start(), container.running))
    expect(container.monitor()).toBe("monitored")
    expect(calls()).toEqual([
      { operation: "start", input: null, output: null },
      { operation: "running", input: null, output: true }
    ])
  })

  it("keeps the handle's members, keys and writes", () => {
    const live = new LiveBox()
    const { container } = ContainerRecording.record(live)
    container.label = "renamed"
    expect(live.label).toBe("renamed")
    expect({ ...container }.label).toBe("renamed")
    expect(Object.keys(container)).toEqual(Object.keys(live))
    expect("monitor" in container).toBe(true)
    expect(Object.hasOwn(container, "absent")).toBe(false)
  })
})

describe("a command whose options omit its output streams", () => {
  it("replays the text and the empty stream the live command had", async () => {
    const { recording, replayed } = await Effect.runPromise(roundTrip(new LiveBox("hi", "")))
    expect(replayed).toEqual({ stdout: "hi", stderr: "", exitCode: 0 })
    expect(recording.calls[0]?.output).toEqual({ stdout: "hi", stderr: "", stderrEmpty: true, exitCode: 0 })
  })

  it("replays the streams the other way round", async () => {
    const { replayed } = await Effect.runPromise(roundTrip(new LiveBox("", "warned")))
    expect(replayed).toEqual({ stdout: "", stderr: "warned", exitCode: 0 })
  })

  it("offers no stream the live command did not have", async () => {
    const { replayed } = await Effect.runPromise(roundTrip(new LiveBox()))
    expect(replayed).toStrictEqual({ stdout: undefined, stderr: undefined, exitCode: 0 })
  })

  it("reads text out of a recording made before empty streams were marked", async () => {
    const calls = [{
      operation: "exec" as const,
      input: { argv: ["echo", "hi"], options: {} },
      output: { stdout: "hi", stderr: "", exitCode: 0 }
    }]
    const replayed = await Effect.runPromise(
      run(ContainerRecording.replay<ContainerRecording.Container>({ calls }).container)
    )
    expect(replayed).toStrictEqual({ stdout: "hi", stderr: undefined, exitCode: 0 })
  })
})
