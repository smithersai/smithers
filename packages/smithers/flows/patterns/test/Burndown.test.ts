import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { describe, it } from "@effect/vitest"
import { FlowEngine } from "@smthrs/engine"
import { Action, DurableDeferred, Fault, Flow, Graph, Interpreter, Sleep, WaitFor } from "@smthrs/flow"
import * as Node from "@smthrs/plan/Node"
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Scheduler from "effect/Scheduler"
import * as Schema from "effect/Schema"
import { expect } from "vitest"
import * as Burndown from "../src/Burndown.ts"
import { PatternError } from "../src/PatternError.ts"

interface Issue {
  readonly id: string
  readonly owner?: string
}

const items = (...ids: ReadonlyArray<string>): ReadonlyArray<Issue> => ids.map((id) => ({ id }))

/** A tape of every member call, in the order the round made them. */
const recorder = () => {
  const tape: Array<string> = []
  const note = (entry: string) => Effect.sync(() => void tape.push(entry))
  return { tape, note }
}

const baseOptions = (note: (entry: string) => Effect.Effect<void>) => ({
  key: "sweep",
  concurrency: 4,
  claim: ({ item }: Burndown.ItemArgs<unknown, Issue>) => note(`claim:${item.id}`),
  work: ({ executionId, item }: Burndown.ItemArgs<unknown, Issue> & { readonly executionId: string }) =>
    Effect.as(note(`work:${item.id}@${executionId}`), `fixed ${item.id}`),
  release: ({ item, status }: Burndown.ItemArgs<unknown, Issue> & { readonly status: Burndown.Status }) =>
    note(`release:${item.id}:${status}`)
})

/** Work that takes `millis[item.id]` milliseconds and notes when it finishes. */
const timed =
  (note: (entry: string) => Effect.Effect<void>, millis: Record<string, number>) =>
  ({ item }: Burndown.ItemArgs<unknown, Issue>) =>
    Effect.as(Effect.andThen(Effect.sleep(millis[item.id] ?? 0), note(`worked:${item.id}`)), `fixed ${item.id}`)

const runRound = <W, E, L = unknown>(
  input: Partial<Burndown.RoundInput<unknown, Issue>> & { readonly items: ReadonlyArray<Issue> },
  options: Burndown.RoundOptions<unknown, Issue, W, E, never, L>
) => Effect.runPromise(Burndown.round({ input: { repo: "acme/app" }, round: 0, ...input }, options))

const refusedRound = (input: Record<string, unknown>, options: Record<string, unknown> = {}) => {
  const { note } = recorder()
  return Effect.runPromise(
    Effect.flip(
      Burndown.round(
        { input: undefined, round: 0, items: items("a"), ...input } as never,
        { ...baseOptions(note), ...options } as never
      )
    )
  )
}

describe("Burndown.round", () => {
  it("bounds duplicate item ids in validation errors before invoking members", async () => {
    const id = "a".repeat(100_000)
    const { note, tape } = recorder()
    const error = await Effect.runPromise(
      Effect.flip(Burndown.round({ input: null, round: 0, items: items(id, id) }, baseOptions(note)))
    )
    expect(error).toMatchObject({ code: "invalid_input" })
    expect(error.message.length).toBeLessThan(200)
    expect(error.message).toContain(id.slice(0, 64))
    expect(error.message).toContain(String(id.length))
    expect(tape).toEqual([])
  })

  it("starts with fresh requeue counts on each execution of the same round Effect", async () => {
    Fault.register("BurndownTestInfra", "infra")
    const { note } = recorder()
    let attempts = 0
    const round = Burndown.round({ input: null, round: 0, items: items("a") }, {
      ...baseOptions(note),
      work: () =>
        Effect.suspend(() =>
          attempts++ === 0 ? Effect.fail({ _tag: "BurndownTestInfra", message: "offline" }) : Effect.succeed("ok")
        )
    })
    const results = await Effect.runPromise(Effect.all([round, round], { concurrency: 1 }))
    expect(results[0]!.rows[0]).toMatchObject({ status: "requeued", requeues: 1 })
    expect(results[1]!.rows[0]).toEqual({ id: "a", status: "landed", detail: "" })
  })

  it("reads carried requeue counts when the round is built, not when it runs", async () => {
    Fault.register("BurndownTestInfra", "infra")
    const { note } = recorder()
    const rows: Array<{ id: string; status: "requeued"; detail: string; requeues: number }> = [
      { id: "a", status: "requeued", detail: "offline", requeues: 2 }
    ]
    const round = Burndown.round({ input: null, round: 1, items: items("a"), rows }, {
      ...baseOptions(note),
      maxRequeues: 3,
      work: () => Effect.fail({ _tag: "BurndownTestInfra", message: "offline" })
    })
    // An edit to the caller's row after the round was built does not reach it.
    rows[0]!.requeues = 3
    const result = await Effect.runPromise(round)
    expect(result.rows[0]).toMatchObject({ status: "requeued", requeues: 3 })
  })

  it("releases a claim when interruption arrives as acquisition succeeds", async () => {
    const held = new Set<string>()
    const released: Array<string> = []
    const { note, tape } = recorder()
    const exit = await Effect.runPromiseExit(Burndown.round({ input: null, round: 0, items: items("a") }, {
      ...baseOptions(note),
      claim: ({ item }) =>
        Effect.uninterruptible(Effect.withFiber((fiber) =>
          Effect.sync(() => {
            held.add(item.id)
            // Deliver cancellation at the successful acquisition boundary.
            fiber.interruptUnsafe()
          })
        )),
      release: ({ item }) =>
        Effect.sync(() => {
          held.delete(item.id)
          released.push(item.id)
        })
    }))
    expect(Exit.isFailure(exit)).toBe(true)
    expect(released).toEqual(["a"])
    expect([...held]).toEqual([])
    expect(tape).toEqual([])
  })

  it("claims, works, and releases only the items selection calls ours", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: [{ id: "a" }, { id: "b", owner: "mac-mini" }, { id: "c" }] }, {
      ...baseOptions(note),
      select: ({ item }) =>
        Effect.succeed(item.owner === undefined ? Burndown.ours : Burndown.skip(`held by ${item.owner}`)),
      detail: (output: string) => output
    })

    expect(result).toEqual({
      rows: [
        { id: "a", status: "landed", detail: "fixed a" },
        { id: "b", status: "skipped", detail: "held by mac-mini" },
        { id: "c", status: "landed", detail: "fixed c" }
      ],
      launched: 2,
      deferred: 0
    })
    expect(tape.filter((entry) => entry.includes(":b"))).toEqual([])
    expect(tape).toContain("work:a@sweep/a")
    expect(tape).toContain("release:c:landed")
  })

  it("skips an item whose selection is malformed or fails, and reconsiders nothing settled", async () => {
    const { note, tape } = recorder()
    const answers: Record<string, Effect.Effect<Burndown.Selection, string>> = {
      a: Effect.succeed({ _tag: "Skip", detail: 7 } as never),
      b: Effect.succeed({ _tag: "Launch" } as never),
      c: Effect.fail("claims unreadable"),
      d: Effect.fail({ message: "rate limited" } as never),
      f: Effect.succeed(Burndown.ours)
    }
    const result = await runRound({ items: items("a", "b", "c", "d", "e", "f"), settled: ["e"] }, {
      ...baseOptions(note),
      select: ({ item }) => answers[item.id]!
    })

    expect(result.rows).toEqual([
      { id: "a", status: "skipped", detail: "selection did not answer ours" },
      { id: "b", status: "skipped", detail: "selection did not answer ours" },
      { id: "c", status: "skipped", detail: "select failed: claims unreadable" },
      { id: "d", status: "skipped", detail: "select failed: rate limited" },
      { id: "f", status: "landed", detail: "" }
    ])
    expect(result.launched).toBe(1)
    expect(tape.filter((entry) => !entry.endsWith(":f") && !entry.includes("@sweep/f") && !entry.includes(":f:")))
      .toEqual([])
  })

  it("stops a round that launched nothing because selection erred, naming the cause, before any claim", async () => {
    const { note, tape } = recorder()
    const answers: Record<string, Effect.Effect<Burndown.Selection, string>> = {
      parked: Effect.succeed(Burndown.skip("parked")),
      broken: Effect.fail("triage: unconfigured: no judge"),
      malformed: Effect.succeed({ _tag: "Launch" } as never)
    }
    const exit = await Effect.runPromiseExit(
      Burndown.round({ input: null, round: 4, items: items("parked", "broken", "malformed") }, {
        ...baseOptions(note),
        select: ({ item }) => answers[item.id]!
      })
    )

    expect(Exit.isFailure(exit)).toBe(true)
    const stop = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === "Fail") : undefined
    expect(stop?._tag === "Fail" ? stop.error : undefined).toBeInstanceOf(Burndown.Stop)
    const message = stop?._tag === "Fail" ? (stop.error as Burndown.Stop).message : ""
    expect(message).toContain("round 4 launched nothing")
    expect(message).toContain("2 of 3")
    expect(message).toContain("broken: select failed: triage: unconfigured: no judge")
    expect(tape).toEqual([])
  })

  it("does not stop a round whose skips are all policy, or whose erring selection is requeued", async () => {
    Fault.register("BurndownTestInfra", "infra")
    const { note, tape } = recorder()
    const skipped = await runRound({ items: items("a", "b") }, {
      ...baseOptions(note),
      select: ({ item }) => Effect.succeed(Burndown.skip(`claimed elsewhere ${item.id}`))
    })
    expect(skipped).toEqual({
      rows: [
        { id: "a", status: "skipped", detail: "claimed elsewhere a" },
        { id: "b", status: "skipped", detail: "claimed elsewhere b" }
      ],
      launched: 0,
      deferred: 0
    })
    const requeued = await runRound({ items: items("outage", "broken") }, {
      ...baseOptions(note),
      select: ({ item }) =>
        item.id === "outage"
          ? Effect.fail({ _tag: "BurndownTestInfra", message: "judge unreachable" })
          : Effect.fail({ message: "judge answered badly" })
    })
    expect(requeued.rows).toEqual([
      { id: "outage", status: "requeued", detail: "select: judge unreachable", requeues: 1 },
      { id: "broken", status: "skipped", detail: "select failed: judge answered badly" }
    ])
    expect(tape).toEqual([])
  })

  it("reports a held claim as held, never works or releases it, and leaves it settled", async () => {
    const { note, tape } = recorder()
    const claim = ({ item }: Burndown.ItemArgs<unknown, Issue>) =>
      item.id === "a"
        ? Effect.andThen(note("claim:a"), Effect.fail(new Burndown.Held({ message: "claimed by mac-mini" })))
        : note(`claim:${item.id}`)
    const first = await runRound({ items: items("a", "b") }, { ...baseOptions(note), claim })

    expect(first.rows).toEqual([
      { id: "a", status: "held", detail: "claimed by mac-mini" },
      { id: "b", status: "landed", detail: "" }
    ])
    expect(tape.filter((entry) => entry.endsWith(":a") || entry.includes(":a:") || entry.includes("@sweep/a")))
      .toEqual(["claim:a"])

    // The next round carries the settled ids, so the held item is not claimed again.
    tape.length = 0
    const settled = first.rows.map((row) => row.id)
    const second = await runRound({ items: items("a", "b"), settled, round: 1 }, { ...baseOptions(note), claim })
    expect(second).toEqual({ rows: [], launched: 0, deferred: 0 })
    expect(tape).toEqual([])
  })

  it("fails an item whose claim fails for another reason, without releasing it", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a") }, {
      ...baseOptions(note),
      claim: () => Effect.fail("issue-claim exited 1")
    })

    expect(result.rows).toEqual([{ id: "a", status: "failed", detail: "claim: issue-claim exited 1" }])
    expect(tape).toEqual([])
  })

  it("releases a claim after the work fails, and one failure leaves its siblings running", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a", "b") }, {
      ...baseOptions(note),
      work: ({ item }) =>
        item.id === "a"
          ? Effect.fail(new Error("agent exited 2"))
          : Effect.as(Effect.andThen(Effect.sleep("5 millis"), note("work:b")), "ok")
    })

    expect(result.rows).toEqual([
      { id: "a", status: "failed", detail: "work: agent exited 2" },
      { id: "b", status: "landed", detail: "" }
    ])
    // The failed item is released at once, not after its sibling finishes.
    expect(tape).toEqual(["claim:a", "claim:b", "release:a:failed", "work:b", "release:b:landed"])
  })

  it("appends a release failure to the row without changing its status", async () => {
    const { note } = recorder()
    const result = await runRound({ items: items("a", "b") }, {
      ...baseOptions(note),
      work: ({ item }) => item.id === "a" ? Effect.fail("boom") : Effect.succeed("ok"),
      release: ({ item }) => Effect.fail(`label ${item.id} not removed`)
    })

    expect(result.rows).toEqual([
      { id: "a", status: "failed", detail: "work: boom; release: label a not removed" },
      { id: "b", status: "landed", detail: "release: label b not removed" }
    ])
  })

  it("requeues an item whose work was interrupted without a recorded cancel, and settles nothing", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a", "b") }, {
      ...baseOptions(note),
      work: ({ item }) => item.id === "a" ? Effect.interrupt : Effect.succeed(`fixed ${item.id}`),
      release: ({ detail, item, status }) => note(`release:${item.id}:${status}:${detail}`),
      detail: (output: string) => output
    })

    expect(result.rows).toEqual([
      { id: "a", status: "requeued", detail: "work: interrupted" },
      { id: "b", status: "landed", detail: "fixed b" }
    ])
    expect(result.launched).toBe(2)
    expect(tape.filter((entry) => entry.startsWith("release:"))).toEqual([
      "release:a:requeued:work: interrupted",
      "release:b:landed:fixed b"
    ])
  })

  it("asks cancelled about an interrupted item only, and settles it failed when a cancel was recorded", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a", "b") }, {
      ...baseOptions(note),
      work: ({ item }) => item.id === "a" ? Effect.interrupt : Effect.succeed(`fixed ${item.id}`),
      cancelled: ({ executionId, item }) => Effect.as(note(`cancelled:${item.id}@${executionId}`), true),
      detail: (output: string) => output
    })

    expect(result.rows).toEqual([
      { id: "a", status: "failed", detail: "work: interrupted" },
      { id: "b", status: "landed", detail: "fixed b" }
    ])
    expect(tape.filter((entry) => !entry.startsWith("claim:") && !entry.startsWith("work:"))).toEqual([
      "cancelled:a@sweep/a",
      "release:a:failed",
      "release:b:landed"
    ])
  })

  it("requeues an interrupted item when cancelled answers false or fails", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a", "b") }, {
      ...baseOptions(note),
      work: () => Effect.interrupt,
      cancelled: ({ item }) => item.id === "a" ? Effect.succeed(false) : Effect.fail("run store unreachable")
    })

    expect(result.rows).toEqual([
      { id: "a", status: "requeued", detail: "work: interrupted" },
      { id: "b", status: "requeued", detail: "work: interrupted" }
    ])
    expect(tape.filter((entry) => entry.startsWith("release:"))).toEqual(["release:a:requeued", "release:b:requeued"])
  })

  it("requeues every open claim when the round itself is interrupted without a recorded cancel", async () => {
    const { note, tape } = recorder()
    const exit = await Effect.runPromiseExit(
      Effect.gen(function*() {
        const fiber = yield* Effect.forkChild(
          Burndown.round({ input: undefined, round: 0, items: items("a") }, {
            ...baseOptions(note),
            work: () => Effect.never,
            release: ({ detail, item, status }) => note(`release:${item.id}:${status}:${detail}`)
          })
        )
        yield* Effect.yieldNow
        yield* Effect.sleep("5 millis")
        yield* Fiber.interrupt(fiber)
        return yield* Fiber.await(fiber)
      })
    )

    expect(Exit.isSuccess(exit) && Exit.hasInterrupts(exit.value)).toBe(true)
    expect(tape).toEqual(["claim:a", "release:a:requeued:round interrupted"])
  })

  it("releases every open claim failed when the round is interrupted by a recorded cancel", async () => {
    const { note, tape } = recorder()
    await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* Effect.forkChild(
          Burndown.round({ input: undefined, round: 0, items: items("a", "b") }, {
            ...baseOptions(note),
            work: () => Effect.never,
            cancelled: ({ item }) => Effect.succeed(item.id === "a"),
            release: ({ detail, item, status }) => note(`release:${item.id}:${status}:${detail}`)
          })
        )
        yield* Effect.sleep("5 millis")
        yield* Fiber.interrupt(fiber)
        yield* Fiber.await(fiber)
      })
    )

    expect(tape.filter((entry) => entry.startsWith("release:")).sort()).toEqual([
      "release:a:failed:round died",
      "release:b:requeued:round interrupted"
    ])
  })

  it("finishes a release already in flight when the round is interrupted", async () => {
    const { note, tape } = recorder()
    await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* Effect.forkChild(
          Burndown.round({ input: undefined, round: 0, items: items("a", "b") }, {
            ...baseOptions(note),
            work: ({ item }) => item.id === "a" ? Effect.succeed("ok") : Effect.never,
            release: ({ item, status }) => Effect.andThen(Effect.sleep(20), note(`release:${item.id}:${status}`))
          })
        )
        yield* Effect.sleep(5)
        yield* Fiber.interrupt(fiber)
      })
    )

    expect(tape).toEqual(["claim:a", "claim:b", "release:a:landed", "release:b:requeued"])
  })

  it("lands and releases an item as soon as its work finishes, while a slower item still works", async () => {
    const { note, tape } = recorder()
    const fastReleased = await Effect.runPromise(Deferred.make<void>())
    const result = await runRound({ items: items("slow", "fast") }, {
      ...baseOptions(note),
      work: ({ item }) =>
        Effect.gen(function*() {
          if (item.id === "slow") yield* Deferred.await(fastReleased)
          yield* note(`worked:${item.id}`)
          return `fixed ${item.id}`
        }),
      land: ({ item }) => note(`land:${item.id}`),
      release: ({ item, status }) =>
        Effect.gen(function*() {
          yield* note(`release:${item.id}:${status}`)
          if (item.id === "fast") yield* Deferred.succeed(fastReleased, undefined)
        })
    })

    // Rows keep discovery order; landings follow the order work finished.
    expect(result.rows.map((row) => `${row.id}:${row.status}`)).toEqual(["slow:landed", "fast:landed"])
    expect(tape).toEqual([
      "claim:slow",
      "claim:fast",
      "worked:fast",
      "land:fast",
      "release:fast:landed",
      "worked:slow",
      "land:slow",
      "release:slow:landed"
    ])
  })

  it("admits the next ours item into a freed slot while the round's capacity allows", async () => {
    const { note, tape } = recorder()
    const slowStarted = await Effect.runPromise(Deferred.make<void>())
    const lastReleased = await Effect.runPromise(Deferred.make<void>())
    let inFlight = 0
    let widest = 0
    const result = await runRound({ items: items("slow", "b", "c", "d"), slots: 2 }, {
      ...baseOptions(note),
      capacity: ({ input, round }) =>
        Effect.as(note(`capacity:${(input as { repo: string }).repo}:${round}`), Burndown.available(2)),
      work: ({ item }) =>
        Effect.gen(function*() {
          inFlight += 1
          widest = Math.max(widest, inFlight)
          if (item.id === "slow") {
            yield* Deferred.succeed(slowStarted, undefined)
            yield* Deferred.await(lastReleased)
          } else yield* Deferred.await(slowStarted)
          inFlight -= 1
          yield* note(`worked:${item.id}`)
          return "ok"
        }),
      release: ({ item, status }) =>
        Effect.gen(function*() {
          yield* note(`release:${item.id}:${status}`)
          if (item.id === "d") yield* Deferred.succeed(lastReleased, undefined)
        })
    })

    expect(result.rows.map((row) => `${row.id}:${row.status}`)).toEqual([
      "slow:landed",
      "b:landed",
      "c:landed",
      "d:landed"
    ])
    expect(result).toMatchObject({ launched: 4, deferred: 0 })
    expect(widest).toBe(2)
    // The slow item never held the other slot idle.
    expect(tape.indexOf("release:d:landed")).toBeLessThan(tape.indexOf("worked:slow"))
    // The first `slots` items launch unasked; each later admission asks once.
    expect(tape.filter((entry) => entry.startsWith("capacity:"))).toEqual([
      "capacity:acme/app:0",
      "capacity:acme/app:0"
    ])
  })

  it("defers the remaining items when the round's capacity does not allow another", async () => {
    const answers: ReadonlyArray<Effect.Effect<unknown, string>> = [
      Effect.succeed(Burndown.exhausted("every account is out")),
      Effect.succeed(Burndown.waitUntil(1)),
      Effect.fail("status unreadable"),
      Effect.succeed({ _tag: "Available" }),
      Effect.succeed({ _tag: "Available", slots: 0 }),
      Effect.succeed(undefined)
    ]
    for (const answer of answers) {
      const { note, tape } = recorder()
      const result = await runRound({ items: items("a", "b", "c"), slots: 1 }, {
        ...baseOptions(note),
        capacity: () => answer as Effect.Effect<Burndown.Capacity, string>
      })

      expect(result).toEqual({ rows: [{ id: "a", status: "landed", detail: "" }], launched: 1, deferred: 2 })
      expect(tape).toEqual(["claim:a", "work:a@sweep/a", "release:a:landed"])
    }
  })

  it("retires a freed slot while the capacity is no wider than the work still in flight", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("slow", "b", "c", "d"), slots: 2 }, {
      ...baseOptions(note),
      capacity: () => Effect.succeed(Burndown.available(1)),
      work: timed(note, { slow: 20 })
    })

    expect(result).toMatchObject({ launched: 4, deferred: 0 })
    // `b`'s slot retires because `slow` already fills the one slot left; the
    // slot `slow` frees then works the rest one at a time.
    expect(tape.filter((entry) => entry.startsWith("claim:") || entry.startsWith("worked:"))).toEqual([
      "claim:slow",
      "claim:b",
      "worked:b",
      "worked:slow",
      "claim:c",
      "worked:c",
      "claim:d",
      "worked:d"
    ])
  })

  it("admits an item once when two freed slots ask for it together", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a", "b", "c"), slots: 2 }, {
      ...baseOptions(note),
      capacity: () => Effect.as(Effect.andThen(note("capacity"), Effect.sleep(5)), Burndown.available(2))
    })

    expect(result).toMatchObject({ launched: 3, deferred: 0 })
    // The second freed slot waits for the first admission, finds nothing left,
    // and never asks.
    expect(tape.filter((entry) => entry === "capacity" || entry === "claim:c")).toEqual([
      "capacity",
      "claim:c"
    ])
  })

  it("never admits past the capacity's slots when two freed slots ask within one round trip", async () => {
    // A slow capacity read holds the slots `a` and `b` free inside it at once.
    // Each scheduler budget moves where the fibers yield between an answer and
    // the next item's launch; a budget of 3 yields right after the answer.
    for (let ops = 3; ops <= 32; ops++) {
      const { note } = recorder()
      const lastStarted = await Effect.runPromise(Deferred.make<void>())
      let inFlight = 0
      let widest = 0
      const result = await Effect.runPromise(
        Burndown.round({ input: undefined, round: 0, items: items("a", "b", "c", "d", "e", "f"), slots: 4 }, {
          ...baseOptions(note),
          capacity: () => Effect.as(Effect.sleep(5), Burndown.available(3)),
          work: ({ item }) =>
            Effect.gen(function*() {
              inFlight += 1
              if (item.id === "e" || item.id === "f") widest = Math.max(widest, inFlight)
              if (item.id === "e") yield* Effect.sleep(20)
              if (item.id === "f") yield* Deferred.succeed(lastStarted, undefined)
              if (item.id === "c" || item.id === "d") yield* Deferred.await(lastStarted)
              inFlight -= 1
              return "ok"
            })
        }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, ops))
      )

      expect(result).toMatchObject({ launched: 6, deferred: 0 })
      // `c` and `d` still work, so `Available(3)` leaves room for one more.
      expect({ ops, widest }).toEqual({ ops, widest: 3 })
    }
  })

  it("lands worked items one at a time, in discovery order, and quarantines a failed landing", async () => {
    const { note, tape } = recorder()
    let inFlight = 0
    let widest = 0
    const result = await runRound({ items: items("a", "b", "c") }, {
      ...baseOptions(note),
      land: ({ item, output }) =>
        Effect.gen(function*() {
          inFlight += 1
          widest = Math.max(widest, inFlight)
          yield* Effect.sleep("2 millis")
          inFlight -= 1
          yield* note(`land:${item.id}:${output}`)
          if (item.id === "b") return yield* Effect.fail("merge conflict")
        }),
      detail: (output: string) => output
    })

    expect(result.rows).toEqual([
      { id: "a", status: "landed", detail: "fixed a" },
      { id: "b", status: "failed", detail: "land: merge conflict" },
      { id: "c", status: "landed", detail: "fixed c" }
    ])
    expect(widest).toBe(1)
    expect(tape.filter((entry) => entry.startsWith("land:"))).toEqual([
      "land:a:fixed a",
      "land:b:fixed b",
      "land:c:fixed c"
    ])
    expect(tape.filter((entry) => entry.startsWith("release:"))).toEqual([
      "release:a:landed",
      "release:b:failed",
      "release:c:landed"
    ])
  })

  it("runs up to landConcurrency landings at once, starting them in the order work finished", async () => {
    const { note, tape } = recorder()
    let inFlight = 0
    let widest = 0
    const result = await runRound({ items: items("a", "b", "c", "d") }, {
      ...baseOptions(note),
      work: timed(note, { a: 1, b: 2, c: 3, d: 4 }),
      landConcurrency: 2,
      land: ({ item }) =>
        Effect.gen(function*() {
          yield* note(`land:${item.id}`)
          inFlight += 1
          widest = Math.max(widest, inFlight)
          yield* Effect.sleep("20 millis")
          inFlight -= 1
          if (item.id === "b") return yield* Effect.fail("red")
        })
    })

    expect(result.rows.map((row) => `${row.id}:${row.status}`)).toEqual([
      "a:landed",
      "b:failed",
      "c:landed",
      "d:landed"
    ])
    expect(widest).toBe(2)
    expect(tape.filter((entry) => entry.startsWith("land:"))).toEqual(["land:a", "land:b", "land:c", "land:d"])
  })

  it("accepts maximum landConcurrency with an empty backlog", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: [] }, {
      ...baseOptions(note),
      landConcurrency: Number.MAX_SAFE_INTEGER,
      land: () => note("land")
    })
    expect(result).toEqual({ rows: [], launched: 0, deferred: 0 })
    expect(tape).toEqual([])
  })

  it("lands and releases one item once at maximum landConcurrency", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a") }, {
      ...baseOptions(note),
      landConcurrency: Number.MAX_SAFE_INTEGER,
      land: () => note("land")
    })
    expect(result).toEqual({ rows: [{ id: "a", status: "landed", detail: "" }], launched: 1, deferred: 0 })
    expect(tape).toEqual(["claim:a", "work:a@sweep/a", "land", "release:a:landed"])
  })

  it("keeps a successful landing and both diagnostics when detail and release fail", async () => {
    const { note, tape } = recorder()
    const releases: Array<{ status: Burndown.Status; detail: string }> = []
    const result = await runRound({
      items: items("a"),
      rows: [{ id: "a", status: "requeued", detail: "offline", requeues: 1 }]
    }, {
      ...baseOptions(note),
      land: () => Effect.as(note("land"), "rev-a"),
      detail: (output: string, revision: string | undefined) => {
        throw new Error(`cannot render ${output} at ${revision}`)
      },
      release: ({ status, detail }) => {
        releases.push({ status, detail })
        return Effect.fail("cleanup failed")
      }
    })
    expect(tape).toEqual(["claim:a", "work:a@sweep/a", "land"])
    expect(releases).toEqual([
      { status: "landed", detail: expect.stringContaining("detail: cannot render fixed a at rev-a") }
    ])
    expect(result.rows).toEqual([
      { id: "a", status: "landed", detail: `${releases[0]!.detail}; release: cleanup failed`, requeues: 1 }
    ])
  })

  it("hands what land answered to detail, and each row's detail to release", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a", "b") }, {
      ...baseOptions(note),
      land: ({ item }): Effect.Effect<string, string> =>
        item.id === "a" ? Effect.succeed(`rev-${item.id}`) : Effect.fail("checks red"),
      detail: (output: string, landing: string | undefined) => `${output} as ${landing}`,
      release: ({ detail, item, status }) => note(`release:${item.id}:${status}:${detail}`)
    })

    expect(result.rows).toEqual([
      { id: "a", status: "landed", detail: "fixed a as rev-a" },
      { id: "b", status: "failed", detail: "land: checks red" }
    ])
    expect(tape.filter((entry) => entry.startsWith("release:"))).toEqual([
      "release:a:landed:fixed a as rev-a",
      "release:b:failed:land: checks red"
    ])
  })

  it("renders a landed detail with no landing when there is no land member", async () => {
    const seen: Array<unknown> = []
    const { note } = recorder()
    await runRound({ items: items("a") }, {
      ...baseOptions(note),
      detail: (output: string, landing: unknown) => {
        seen.push(landing)
        return output
      }
    })

    expect(seen).toEqual([undefined])
  })

  it("skips the merge queue when nothing worked", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a") }, {
      ...baseOptions(note),
      work: () => Effect.fail("boom"),
      land: () => note("land")
    })

    expect(result.rows).toEqual([{ id: "a", status: "failed", detail: "work: boom" }])
    expect(tape).not.toContain("land")
  })

  it("never runs more than concurrency items at once", async () => {
    let inFlight = 0
    let widest = 0
    const { note } = recorder()
    const result = await runRound({ items: items("a", "b", "c", "d", "e", "f") }, {
      ...baseOptions(note),
      concurrency: 2,
      work: () =>
        Effect.gen(function*() {
          inFlight += 1
          widest = Math.max(widest, inFlight)
          yield* Effect.sleep("3 millis")
          inFlight -= 1
          return "ok"
        })
    })

    expect(result.launched).toBe(6)
    expect(widest).toBe(2)
  })

  it("launches only as many items as the capacity has slots and defers the rest", async () => {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("a", "b", "c"), slots: 2 }, baseOptions(note))

    expect(result).toEqual({
      rows: [{ id: "a", status: "landed", detail: "" }, { id: "b", status: "landed", detail: "" }],
      launched: 2,
      deferred: 1
    })
    expect(tape).not.toContain("claim:c")
  })

  it("snapshots item ids at the call", async () => {
    const { note } = recorder()
    const backlog = [{ id: "a" }]
    const effect = Burndown.round({ input: undefined, round: 0, items: backlog }, baseOptions(note))
    ;(backlog[0] as { id: string }).id = "z"
    backlog.push({ id: "b" })

    expect((await Effect.runPromise(effect)).rows.map((row) => row.id)).toEqual(["a"])
  })

  it("refuses a malformed round before any member runs", async () => {
    const refusals = [
      [{}, { key: " " }, "invalid_decorator", "Burndown key must be a nonblank string"],
      [{}, { key: 3 }, "invalid_decorator", "Burndown key must be a nonblank string"],
      [{}, { concurrency: 0 }, "invalid_decorator", "Burndown concurrency must be a positive safe integer, received 0"],
      [{ round: -1 }, {}, "invalid_input", "Burndown round must be a non-negative safe integer"],
      [{ round: "1" }, {}, "invalid_input", "Burndown round must be a non-negative safe integer"],
      [{ round: 0.5 }, {}, "invalid_input", "Burndown round must be a non-negative safe integer"],
      [{ slots: 0 }, {}, "invalid_input", "Burndown slots must be a positive safe integer"],
      [{ slots: "2" }, {}, "invalid_input", "Burndown slots must be a positive safe integer"],
      [{}, { landConcurrency: 0 }, "invalid_decorator", "Burndown landConcurrency must be a positive safe integer"],
      [{}, { landConcurrency: 1.5 }, "invalid_decorator", "Burndown landConcurrency must be a positive safe integer"],
      [{ settled: "a" }, {}, "invalid_input", "Burndown settled must be an array of item ids"],
      [{ items: { a: 1 } }, {}, "invalid_input", "Burndown items must be an array"],
      [{ items: [{ id: "" }] }, {}, "invalid_input", "Burndown items must each have a nonblank string id"],
      [{ items: [{ id: 1 }] }, {}, "invalid_input", "Burndown items must each have a nonblank string id"],
      [{ items: [null] }, {}, "invalid_input", "Burndown items must each have a nonblank string id"],
      [
        { items: [Object.create({ id: "inherited" })] },
        {},
        "invalid_input",
        "Burndown items must each have a nonblank string id"
      ],
      [
        { items: [{ id: "a" }, { id: "a" }] },
        {},
        "invalid_input",
        "Burndown item ids must be unique, \"a\" (length 1) repeats"
      ]
    ] as const
    for (const [input, options, code, message] of refusals) {
      const error = await refusedRound(input, options)
      expect(error).toBeInstanceOf(PatternError)
      expect(error).toMatchObject({ code, message })
    }
  })
})

// The work flow a restart must reattach to: its one action counts how often it
// really ran, so a duplicate child is visible.
const workRuns: Array<string> = []

const Fix = Action.make("burndown-test/fix", {
  payload: { issue: Schema.String },
  success: Schema.String
})

const Work = Flow.make("burndown-test/work", {
  payload: { issue: Schema.String },
  success: Schema.String,
  body: ({ issue }) => Fix.call({ issue })
})

const fixLayer = Fix.toLayer(({ issue }) =>
  Effect.sync(() => {
    workRuns.push(issue)
    return `fixed ${issue}`
  })
)

const host = (flow: unknown, ...layers: ReadonlyArray<Layer.Layer<any, any, any>>) =>
  Layer.mergeAll(Interpreter.layer(flow as never), Sleep.layer, WaitFor.layer, ...layers).pipe(
    Layer.provideMerge(Action.layerImplementations),
    Layer.provideMerge(FlowEngine.layerMemory),
    Layer.provideMerge(NodeCrypto.layer)
  ) as Layer.Layer<any, never, never>

describe("Burndown.child", () => {
  it("hands land and detail the child's success at its declared type", async () => {
    const Patch = Flow.make("burndown-test/patch", {
      payload: { issue: Schema.String },
      success: Schema.Struct({ patch: Schema.String }),
      body: ({ issue }) => Node.succeed({ patch: `diff for ${issue}` })
    })
    const { note } = recorder()
    const work = Burndown.child(Patch, ({ item }: Burndown.ItemArgs<unknown, Issue>) => ({ issue: item.id }))
    const result = await Effect.runPromise(
      Burndown.round({ input: undefined, round: 0, items: items("7") }, {
        ...baseOptions(note),
        key: "typed-child",
        work,
        land: ({ output }) => Effect.succeed(output.patch.length),
        detail: (output, landing) => `${output.patch}: ${landing} characters`
      }).pipe(Effect.provide(host(Patch)), Effect.scoped) as Effect.Effect<Burndown.RoundResult>
    )

    expect(result.rows).toEqual([{ id: "7", status: "landed", detail: "diff for 7: 10 characters" }])
  })

  it("runs work under the derived execution id, so a rerun reattaches instead of duplicating", async () => {
    workRuns.length = 0
    const { note } = recorder()
    const options = {
      ...baseOptions(note),
      key: "issue-sweep/acme",
      work: Burndown.child(Work, ({ item }: Burndown.ItemArgs<unknown, Issue>) => ({ issue: item.id })),
      detail: (output: string) => output
    }
    const twice = Effect.gen(function*() {
      const first = yield* Burndown.round({ input: undefined, round: 0, items: items("1", "2") }, options)
      // The process died before the round was recorded: the rerun claims again
      // and reaches the same child executions.
      const second = yield* Burndown.round({ input: undefined, round: 0, items: items("1", "2") }, options)
      const children = yield* Effect.forEach(["1", "2"], (issue) => Work.poll(`issue-sweep/acme/${issue}`))
      return { first, second, children }
    })
    const { first, second, children } = await Effect.runPromise(
      twice.pipe(Effect.provide(host(Work, fixLayer)), Effect.scoped) as Effect.Effect<any>
    )

    expect(first.rows).toEqual([
      { id: "1", status: "landed", detail: "fixed 1" },
      { id: "2", status: "landed", detail: "fixed 2" }
    ])
    expect(second.rows).toEqual(first.rows)
    expect(workRuns.sort()).toEqual(["1", "2"])
    expect(children).toEqual([
      Option.some(new Flow.Complete({ exit: Exit.succeed("fixed 1") })),
      Option.some(new Flow.Complete({ exit: Exit.succeed("fixed 2") }))
    ])
  })
})

// The declared lineage. Members are actions answering from a per-test script,
// because a body builds once and cannot see a run-time answer.
const Discover = Action.make("burndown-test/discover", {
  payload: { input: Schema.Unknown, round: Schema.Number },
  success: Schema.Array(Schema.Struct({ id: Schema.String, owner: Schema.optional(Schema.String) }))
})

const Capacity = Action.make("burndown-test/capacity", {
  payload: { input: Schema.Unknown, round: Schema.Number },
  success: Burndown.Capacity
})

const Dispatch = Burndown.dispatch("burndown-test/dispatch")

interface Script {
  readonly discover: (round: number) => ReadonlyArray<Issue>
  readonly capacity?: (call: number) => Burndown.Capacity
  readonly work?: (item: Issue) => Effect.Effect<string, string>
  readonly claim?: (item: Issue) => Effect.Effect<void, string | Burndown.Held>
  readonly select?: (item: Issue, round: number) => Burndown.Selection
}

const scripted = (script: Script) => {
  const { note, tape } = recorder()
  let capacityCalls = 0
  const layers = [
    Discover.toLayer(({ round }) => Effect.as(note(`discover:${round}`), script.discover(round))),
    Capacity.toLayer(({ round }) =>
      Effect.as(
        note(`capacity:${round}`),
        script.capacity === undefined ? Burndown.available(1) : script.capacity(capacityCalls++)
      )
    ),
    Burndown.layer(Dispatch, {
      key: "test",
      concurrency: 2,
      ...(script.select === undefined ? {} : {
        select: ({ item, round }: Burndown.ItemArgs<unknown, Issue>) => Effect.succeed(script.select!(item, round))
      }),
      claim: ({ item }) => Effect.andThen(note(`claim:${item.id}`), script.claim?.(item) ?? Effect.void),
      work: ({ item, round }) =>
        Effect.andThen(note(`work:${item.id}@${round}`), script.work?.(item) ?? Effect.succeed("ok")),
      release: ({ item, status }) => note(`release:${item.id}:${status}`)
    })
  ]
  return { tape, layers }
}

let executions = 0

const settle = (flow: Burndown.BurndownFlow, payload: unknown, layers: ReadonlyArray<Layer.Layer<any, any, any>>) =>
  Effect.runPromise(
    (flow.execute(payload as never, { executionId: `burndown-${++executions}` }) as Effect.Effect<any, any, any>).pipe(
      Effect.provide(host(flow, ...layers)),
      Effect.scoped
    ) as Effect.Effect<Burndown.Result>
  )

const settleExit = (
  flow: Burndown.BurndownFlow,
  payload: unknown,
  layers: ReadonlyArray<Layer.Layer<any, any, any>>
) =>
  Effect.runPromiseExit(
    (flow.execute(payload as never, { executionId: `burndown-${++executions}` }) as Effect.Effect<any, any, any>).pipe(
      Effect.provide(host(flow, ...layers)),
      Effect.scoped
    ) as Effect.Effect<Burndown.Result, unknown>
  )

describe("Burndown.make", () => {
  it("checks member payload and result contracts for actions and flows", () => {
    const wrongPayload = { unrelated: Schema.String }
    const roundPayload = { input: Schema.Unknown, round: Schema.Number }
    const WrongDiscover = Action.make("burndown-types/discover-payload", {
      payload: wrongPayload,
      success: Discover.successSchema
    })
    const WrongDispatch = Action.make("burndown-types/dispatch-payload", {
      payload: wrongPayload,
      success: Burndown.RoundResult
    })
    const WrongCapacity = Action.make("burndown-types/capacity-payload", {
      payload: wrongPayload,
      success: Burndown.Capacity
    })
    const WrongDiscoverResult = Flow.make("burndown-types/discover-result", {
      payload: roundPayload,
      success: Schema.Number,
      body: () => Node.succeed(0)
    })
    const WrongDispatchResult = Action.make("burndown-types/dispatch-result", {
      payload: Burndown.DispatchPayload,
      success: Schema.String
    })
    const WrongCapacityResult = Flow.make("burndown-types/capacity-result", {
      payload: roundPayload,
      success: Schema.String,
      body: () => Node.succeed("available")
    })
    // @ts-expect-error Discovery must accept input and round.
    Burndown.make({ discover: WrongDiscover, dispatch: Dispatch, maxRounds: 1 })
    // @ts-expect-error Dispatch must accept the payload the lineage sends.
    Burndown.make({ discover: Discover, dispatch: WrongDispatch, maxRounds: 1 })
    // @ts-expect-error Capacity must accept input and round.
    Burndown.make({ discover: Discover, dispatch: Dispatch, capacity: WrongCapacity, maxRounds: 1 })
    // @ts-expect-error Discovery must return items.
    Burndown.make({ discover: WrongDiscoverResult, dispatch: Dispatch, maxRounds: 1 })
    // @ts-expect-error Dispatch must return RoundResult.
    Burndown.make({ discover: Discover, dispatch: WrongDispatchResult, maxRounds: 1 })
    // @ts-expect-error Capacity must return Capacity.
    Burndown.make({ discover: Discover, dispatch: Dispatch, capacity: WrongCapacityResult, maxRounds: 1 })
    const TypedDiscovery = Flow.make("burndown-types/typed-discovery", {
      payload: { input: Schema.Struct({ repo: Schema.String }), round: Schema.Number },
      success: Discover.successSchema,
      body: () => Node.succeed(items("a"))
    })
    expect(Burndown.make({ discover: TypedDiscovery, dispatch: Dispatch, capacity: Capacity, maxRounds: 1 })._tag)
      .toBeDefined()
  })

  it("rediscovers deferred-only work and respects the round budget", async () => {
    for (const maxRounds of [1, 3]) {
      const rounds: Array<number> = []
      const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds })
      const result = await settle(burndown, { input: null }, [
        Discover.toLayer(() => Effect.succeed(items("a"))),
        Dispatch.toLayer(({ round }) =>
          Effect.sync(() => {
            rounds.push(round)
            return round === 0
              ? { launched: 0, deferred: 1, rows: [] }
              : { launched: 0, deferred: 0, rows: [] }
          })
        )
      ])
      expect(result).toEqual({
        rows: [],
        rounds: Math.min(maxRounds, 2),
        stopped: maxRounds === 1 ? "max_rounds" : "drained"
      })
      expect(rounds).toEqual(maxRounds === 1 ? [0] : [0, 1])
    }
  })

  it("keys the fold by every carried row field that affects its output", () => {
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds: 3 })
    const foldFor = (rows: ReadonlyArray<Burndown.Row>) => {
      const node = Graph.nodes(Graph.build(burndown, { input: null, rows })).find((node) => node.kind === "Map")
      expect(node).toBeDefined()
      const mapper = Node.mapper(node!.ast)!
      return { material: node!.draft.material.body, result: mapper({ launched: 0, deferred: 0, rows: [] }) }
    }
    const original: Burndown.Row = { id: "a", status: "requeued", detail: "old", requeues: 1 }
    const first = foldFor([original])
    expect(foldFor([{ ...original }]).material).toEqual(first.material)
    for (
      const row of [
        { ...original, detail: "changed" },
        { ...original, requeues: 2 },
        { ...original, status: "skipped" as const }
      ]
    ) {
      const changed = foldFor([row])
      expect(changed.result).not.toEqual(first.result)
      expect(changed.material).not.toEqual(first.material)
    }
  })

  it("keeps the default Unknown codec and settles plain discovery failures", async () => {
    const PlainFailure = Schema.Struct({ message: Schema.String })
    const FailedDiscovery = Action.make("burndown-test/plain-failure-discovery", {
      payload: { input: Schema.Unknown, round: Schema.Number },
      success: Discover.successSchema,
      error: PlainFailure
    })
    const failure = { message: "discovery refused" }
    const burndown = Burndown.make({ discover: FailedDiscovery, dispatch: Dispatch, maxRounds: 2 })
    expect(burndown.errorSchema).toBe(Schema.Unknown)
    expect(Schema.encodeUnknownSync(burndown.errorSchema)(failure)).toEqual(failure)
    const exit = await settleExit(burndown, { input: null }, [
      FailedDiscovery.toLayer(() => Effect.fail(failure)),
      Dispatch.toLayer(() => Effect.die("failed discovery must not dispatch"))
    ])
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const reason = exit.cause.reasons.find((reason) => reason._tag === "Fail")
      expect(reason?._tag === "Fail" ? reason.error : undefined).toEqual(failure)
    }
  })

  it("preserves a custom union codec and settles a typed discovery failure", async () => {
    class DiscoveryFailed extends Schema.TaggedError<DiscoveryFailed>()("burndown-test/DiscoveryFailed", {
      message: Schema.String
    }) {}
    const Failure = Schema.Union([DiscoveryFailed, Burndown.Stop])
    const FailedDiscovery = Action.make("burndown-test/typed-failure-discovery", {
      payload: { input: Schema.Unknown, round: Schema.Number },
      success: Discover.successSchema,
      error: DiscoveryFailed
    })
    const failure = new DiscoveryFailed({ message: "provider refused discovery" })
    const burndown = Burndown.make({
      discover: FailedDiscovery,
      dispatch: Dispatch,
      maxRounds: 2,
      error: Failure
    })
    const declaredError: typeof Failure = burndown.errorSchema
    expect(declaredError).toBe(Failure)
    for (const error of [failure, new Burndown.Stop({ message: "round stopped" })]) {
      const encoded = Schema.encodeUnknownSync(burndown.errorSchema)(error)
      expect(JSON.parse(JSON.stringify(encoded))).toEqual(encoded)
      expect(Schema.decodeUnknownSync(burndown.errorSchema)(encoded)).toEqual(error)
    }
    const result = await Effect.runPromise(
      Effect.flip(burndown.execute(
        { input: null },
        { executionId: `burndown-${++executions}` }
      )).pipe(
        Effect.provide(host(
          burndown,
          FailedDiscovery.toLayer(() => Effect.fail(failure)),
          Dispatch.toLayer(() => Effect.die("failed discovery must not dispatch"))
        )),
        Effect.scoped
      )
    )
    expect(result).toBeInstanceOf(DiscoveryFailed)
    expect(result).toEqual(failure)
  })

  it("rediscovers the backlog each round until a round launches nothing", async () => {
    const backlog: Record<number, ReadonlyArray<Issue>> = {
      0: items("a", "b"),
      1: items("a", "b", "c"),
      2: items("a", "b", "c")
    }
    const { layers, tape } = scripted({ discover: (round) => backlog[round] ?? [] })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds: 10 })

    expect(burndown._tag).toBe(
      "burndown(maxRounds=10, capacity=false)[burndown-test/discover, burndown-test/dispatch, ]"
    )
    expect(await settle(burndown, { input: { repo: "acme/app" } }, layers)).toEqual({
      rows: [
        { id: "a", status: "landed", detail: "" },
        { id: "b", status: "landed", detail: "" },
        { id: "c", status: "landed", detail: "" }
      ],
      rounds: 3,
      stopped: "drained"
    })
    expect(tape.filter((entry) => entry.startsWith("discover:"))).toEqual(["discover:0", "discover:1", "discover:2"])
    expect(tape.filter((entry) => entry.startsWith("work:"))).toEqual(["work:a@0", "work:b@0", "work:c@1"])
  })

  it("never retries a held or failed item in a later round, and keeps reconsidering a skipped one", async () => {
    const { layers, tape } = scripted({
      discover: (round) => round < 3 ? items("held", "broken", "fresh") : [],
      claim: (item) => item.id === "held" ? Effect.fail(new Burndown.Held({ message: "mac-mini" })) : Effect.void,
      work: (item) => item.id === "broken" ? Effect.fail("tests red") : Effect.succeed("ok")
    })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds: 5 })

    expect(await settle(burndown, { input: null }, layers)).toEqual({
      rows: [
        { id: "held", status: "held", detail: "mac-mini" },
        { id: "broken", status: "failed", detail: "work: tests red" },
        { id: "fresh", status: "landed", detail: "" }
      ],
      rounds: 2,
      stopped: "drained"
    })
    // Each item is claimed once; the slot the held claim frees takes `fresh`
    // at once, so the two slots' claims interleave.
    expect(tape.filter((entry) => entry.startsWith("claim:")).sort()).toEqual([
      "claim:broken",
      "claim:fresh",
      "claim:held"
    ])
  })

  it("works an item again in a later round after its work was interrupted without a cancel", async () => {
    let attempts = 0
    const { layers, tape } = scripted({
      discover: () => items("a", "b"),
      work: (item) => item.id === "a" && attempts++ === 0 ? Effect.interrupt : Effect.succeed("ok")
    })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds: 5 })

    expect(await settle(burndown, { input: null }, layers)).toEqual({
      rows: [{ id: "a", status: "landed", detail: "" }, { id: "b", status: "landed", detail: "" }],
      rounds: 3,
      stopped: "drained"
    })
    expect(tape.filter((entry) => entry.startsWith("work:a") || entry.startsWith("release:a"))).toEqual([
      "work:a@0",
      "release:a:requeued",
      "work:a@1",
      "release:a:landed"
    ])
  })

  it("replaces a skipped row once a later round calls the item ours", async () => {
    const { layers } = scripted({
      discover: () => items("a", "b"),
      select: (item, round) => item.id === "b" && round === 0 ? Burndown.skip("claimed elsewhere") : Burndown.ours
    })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds: 5 })

    expect(await settle(burndown, { input: null }, layers)).toEqual({
      rows: [{ id: "a", status: "landed", detail: "" }, { id: "b", status: "landed", detail: "" }],
      rounds: 3,
      stopped: "drained"
    })
  })

  it("fails the lineage instead of completing drained when every select errs", async () => {
    const Erring = Burndown.dispatch("burndown-test/erring-dispatch")
    const { note, tape } = recorder()
    const layers = [
      Discover.toLayer(() => Effect.succeed(items("a", "b"))),
      Burndown.layer(Erring, {
        ...baseOptions(note),
        select: ({ item }) => Effect.fail(`triage: unconfigured: no judge for ${item.id}`)
      })
    ]
    const exit = await settleExit(Burndown.make({ discover: Discover, dispatch: Erring, maxRounds: 5 }), {
      input: null
    }, layers)

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const error = exit.cause.reasons.find((reason) => reason._tag === "Fail")
      expect(error?._tag === "Fail" ? error.error : undefined).toBeInstanceOf(Burndown.Stop)
      expect(error?._tag === "Fail" ? (error.error as Burndown.Stop).message : "").toContain(
        "a: select failed: triage: unconfigured: no judge for a"
      )
    }
    expect(tape).toEqual([])
  })

  it("gives every member the lineage's input at the type one member declares", async () => {
    const Typed = Burndown.dispatch("burndown-test/typed-input-dispatch")
    const { note, tape } = recorder()
    const layers = [
      Discover.toLayer(() => Effect.succeed(items("a"))),
      Capacity.toLayer(() => Effect.succeed(Burndown.available(1))),
      Burndown.layer(Typed, {
        key: "typed-input",
        concurrency: 1,
        select: ({ input }: Burndown.ItemArgs<{ readonly repo: string }, Issue>) =>
          Effect.as(note(`select:${input.repo}`), Burndown.ours),
        claim: ({ input }) => note(`claim:${input.repo}`),
        work: ({ input, item }) => Effect.as(note(`work:${input.repo}`), `${input.repo}#${item.id}`),
        land: ({ input, output }) => Effect.as(note(`land:${output}`), input.repo.length),
        release: ({ input }) => note(`release:${input.repo}`),
        detail: (output, landing) => `${output} in ${landing} characters`
      })
    ]
    const burndown = Burndown.make({ discover: Discover, capacity: Capacity, dispatch: Typed, maxRounds: 3 })

    expect(await settle(burndown, { input: { repo: "acme/app" } }, layers)).toEqual({
      rows: [{ id: "a", status: "landed", detail: "acme/app#a in 8 characters" }],
      rounds: 2,
      stopped: "drained"
    })
    expect(tape).toEqual([
      "select:acme/app",
      "claim:acme/app",
      "work:acme/app",
      "land:acme/app#a",
      "release:acme/app"
    ])
  })

  it("still completes drained when a round skips every item by policy", async () => {
    const { layers, tape } = scripted({
      discover: () => items("a", "b"),
      select: (item) => Burndown.skip(`claimed elsewhere ${item.id}`)
    })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds: 5 })

    expect(await settle(burndown, { input: null }, layers)).toEqual({
      rows: [
        { id: "a", status: "skipped", detail: "claimed elsewhere a" },
        { id: "b", status: "skipped", detail: "claimed elsewhere b" }
      ],
      rounds: 1,
      stopped: "drained"
    })
    expect(tape.filter((entry) => entry.startsWith("claim:"))).toEqual([])
  })

  it("keeps a settled row final even when a dispatch reports the item again", async () => {
    const Replaying = Burndown.dispatch("burndown-test/replaying-dispatch")
    const { layers } = scripted({ discover: () => items("a") })
    const burndown = Burndown.make({ discover: Discover, dispatch: Replaying, maxRounds: 3 })
    const replaying = Replaying.toLayer(({ round }) =>
      Effect.succeed(
        round === 0
          ? { rows: [{ id: "a", status: "landed" as const, detail: "first" }], launched: 1, deferred: 0 }
          : { rows: [{ id: "a", status: "failed" as const, detail: "again" }], launched: 0, deferred: 0 }
      )
    )

    expect(await settle(burndown, { input: null }, [...layers, replaying])).toEqual({
      rows: [{ id: "a", status: "landed", detail: "first" }],
      rounds: 2,
      stopped: "drained"
    })
  })

  it("stops at the round budget", async () => {
    const { layers } = scripted({ discover: (round) => items(`item-${round}`) })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, maxRounds: 2, name: "sweep" })

    expect(burndown._tag).toBe("sweep")
    expect(await settle(burndown, { input: null }, layers)).toEqual({
      rows: [
        { id: "item-0", status: "landed", detail: "" },
        { id: "item-1", status: "landed", detail: "" }
      ],
      rounds: 2,
      stopped: "max_rounds"
    })
  })

  it("launches only the capacity's slots and picks the rest up next round", async () => {
    const { layers, tape } = scripted({
      discover: () => items("a", "b", "c"),
      capacity: () => Burndown.available(2)
    })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, capacity: Capacity, maxRounds: 5 })

    const result = await settle(burndown, { input: null }, layers)
    expect(result.rows.map((row) => row.status)).toEqual(["landed", "landed", "landed"])
    expect(result).toMatchObject({ rounds: 3, stopped: "drained" })
    expect(tape.filter((entry) => entry.startsWith("work:"))).toEqual(["work:a@0", "work:b@0", "work:c@1"])
  })

  it("sleeps until the capacity's reset instant, then asks again", async () => {
    const { layers, tape } = scripted({
      discover: () => items("a"),
      capacity: (call) => call === 0 ? Burndown.waitUntil(Date.now() + 20) : Burndown.available(1)
    })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, capacity: Capacity, maxRounds: 5 })
    const started = Date.now()

    const result = await settle(burndown, { input: null }, layers)
    expect(Date.now() - started).toBeGreaterThanOrEqual(15)
    expect(result).toEqual({ rows: [{ id: "a", status: "landed", detail: "" }], rounds: 3, stopped: "drained" })
    expect(tape.slice(0, 3)).toEqual(["capacity:0", "capacity:1", "discover:1"])
  })

  it("parks on exhausted capacity without launching, and resumes when the operator signals", async () => {
    const { layers, tape } = scripted({
      discover: () => items("a"),
      capacity: (call) => call === 0 ? Burndown.exhausted("every account is out of credit") : Burndown.available(1)
    })
    const burndown = Burndown.make({
      discover: Discover,
      dispatch: Dispatch,
      capacity: Capacity,
      maxRounds: 5,
      signal: "accounts-reset"
    })
    const executionId = `burndown-park-${++executions}`
    const program = Effect.gen(function*() {
      yield* burndown.execute({ input: null }, { executionId, discard: true })
      let parked = Option.none<Flow.Result<unknown, unknown>>()
      for (let turn = 0; turn < 50 && Option.isNone(parked); turn++) {
        yield* Effect.sleep("1 millis")
        parked = yield* burndown.poll(executionId)
        if (Option.isSome(parked) && parked.value._tag !== "Suspended") break
        if (Option.isSome(parked)) break
      }
      expect(Option.isSome(parked) && parked.value._tag).toBe("Suspended")
      // Parked: nothing was discovered or launched.
      expect(tape).toEqual(["capacity:0"])

      const gate = Burndown.signal("accounts-reset")
      const token = DurableDeferred.tokenFromExecutionId(gate, { flow: burndown, executionId })
      yield* DurableDeferred.succeed(gate, { token, value: { reset: true } })
      return yield* burndown.execute({ input: null }, { executionId })
    })
    const result = await Effect.runPromise(
      program.pipe(
        Effect.provide(host(burndown, ...layers)),
        Effect.scoped
      ) as Effect.Effect<any>
    )

    expect(result).toEqual({ rows: [{ id: "a", status: "landed", detail: "" }], rounds: 3, stopped: "drained" })
    expect(tape).toEqual([
      "capacity:0",
      "capacity:1",
      "discover:1",
      "claim:a",
      "work:a@1",
      "release:a:landed",
      "capacity:2",
      "discover:2"
    ])
  })

  it("settles at the budget when a park spends the last round", async () => {
    const { layers, tape } = scripted({
      discover: () => items("a"),
      capacity: () => Burndown.waitUntil(0)
    })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, capacity: Capacity, maxRounds: 1 })

    expect(await settle(burndown, { input: null }, layers)).toEqual({ rows: [], rounds: 1, stopped: "max_rounds" })
    expect(tape).toEqual(["capacity:0"])
  })

  it("dies when the capacity member breaks its contract", async () => {
    const { layers, tape } = scripted({ discover: () => items("a"), capacity: () => ({ _tag: "Available", slots: 0 }) })
    const burndown = Burndown.make({ discover: Discover, dispatch: Dispatch, capacity: Capacity, maxRounds: 2 })

    const exit = await settleExit(burndown, { input: null }, layers)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      expect(Cause.hasDies(exit.cause)).toBe(true)
      expect(exit.cause.reasons).toEqual([
        expect.objectContaining({
          _tag: "Die",
          defect: expect.objectContaining({ _tag: "SchemaError", message: expect.stringContaining("slots") })
        })
      ])
    }
    expect(tape).toEqual(["capacity:0"])
  })

  it("dies when the dispatch member breaks its contract", async () => {
    const Broken = Action.make("burndown-test/broken-dispatch", {
      payload: Burndown.DispatchPayload,
      success: Schema.Unknown
    })
    const { layers } = scripted({ discover: () => items("a") })
    // @ts-expect-error Exercise a dispatch that breaks the result contract at runtime.
    const burndown = Burndown.make({ discover: Discover, dispatch: Broken, maxRounds: 2 })

    const exit = await settleExit(burndown, { input: null }, [
      ...layers,
      Broken.toLayer(() => Effect.succeed({ rows: "none" }))
    ])
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      expect(Cause.hasDies(exit.cause)).toBe(true)
      expect(exit.cause.reasons).toEqual([
        expect.objectContaining({
          _tag: "Die",
          defect: expect.objectContaining({ _tag: "SchemaError", message: expect.stringContaining("rows") })
        })
      ])
    }
  })

  it("accepts a lineage deadline and a description", () => {
    const burndown = Burndown.make({
      discover: Discover,
      dispatch: Dispatch,
      maxRounds: 3,
      deadline: "6 hours",
      description: "Work every open issue."
    })

    expect(burndown.description).toBe("Work every open issue.")
    expect(burndown.deadline).toBeDefined()
  })

  it("refuses a declaration it cannot bound", () => {
    const base = { discover: Discover, dispatch: Dispatch }
    for (const maxRounds of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER]) {
      expect(() => Burndown.make({ ...base, maxRounds })).toThrow(
        expect.objectContaining({
          code: "invalid_decorator",
          message: "Burndown maxRounds must be a positive safe integer below Number.MAX_SAFE_INTEGER"
        })
      )
    }
    for (const deadline of ["0 millis", "Infinity", "soon"] as const) {
      expect(() => Burndown.make({ ...base, maxRounds: 1, deadline: deadline as never })).toThrow(
        expect.objectContaining({
          code: "invalid_decorator",
          message: "Burndown deadline must be a positive finite duration"
        })
      )
    }
    expect(() => Burndown.make({ ...base, maxRounds: 1, signal: " " })).toThrow(
      expect.objectContaining({ code: "invalid_decorator", message: "Burndown signal must be a nonblank name" })
    )
  })

  it("names the operator signal through WaitFor", () => {
    expect(Burndown.signal().name).toBe(`WaitFor/${Burndown.DefaultSignal}`)
    expect(Burndown.signal("reset").name).toBe("WaitFor/reset")
  })

  it("builds a dispatch action whose answer decodes as a round result", () => {
    expect(Dispatch.name).toBe("burndown-test/dispatch")
    expect(Dispatch.nondeterministic).toBe(true)
    expect(Node.isNode(Dispatch.call({ input: null, round: 0, items: [], settled: [] }))).toBe(true)
  })
})

describe("Burndown durable external work isolation", () => {
  for (const member of ["select", "claim", "work", "land", "release", "detail"] as const) {
    for (const synchronous of [false, true]) {
      if (member === "detail" && !synchronous) continue
      it(`isolates a ${synchronous ? "throw" : "defect"} in ${member} and releases only acquired claims once`, async () => {
        const { note, tape } = recorder()
        const broken = () => {
          if (synchronous) throw new Error(`${member} exploded`)
          return Effect.die(new Error(`${member} exploded`))
        }
        const result = await runRound({ items: items("bad", "sibling") }, {
          ...baseOptions(note),
          select: ({ item }) => item.id === "bad" && member === "select" ? broken() : Effect.succeed(Burndown.ours),
          claim: ({ item }) => item.id === "bad" && member === "claim" ? broken() : note(`claim:${item.id}`),
          work: ({ item }) => item.id === "bad" && member === "work" ? broken() : Effect.succeed(item.id),
          land: ({ item }) => item.id === "bad" && member === "land" ? broken() : note(`land:${item.id}`),
          release: ({ item, status }) =>
            Effect.andThen(
              note(`release:${item.id}:${status}`),
              Effect.suspend(() => item.id === "bad" && member === "release" ? broken() : Effect.void)
            ),
          detail: (output: string) => {
            if (output === "bad" && member === "detail") throw new Error("detail exploded")
            return output
          }
        })
        expect(result.rows).toHaveLength(2)
        const status = member === "release" || member === "detail" ? "landed" : "failed"
        expect(result.rows[0]).toMatchObject({ id: "bad", status })
        expect(result.rows[0]!.detail).toContain(`${member} exploded`)
        expect(result.rows[0]!.detail).toContain("bug")
        expect(result.rows[0]!.detail).toContain("unregistered")
        expect(result.rows[1]).toMatchObject({ id: "sibling", status: "landed", detail: "sibling" })
        expect(tape.filter((entry) => entry.startsWith("release:sibling:"))).toEqual(["release:sibling:landed"])
        expect(tape.filter((entry) => entry.startsWith("release:bad:"))).toEqual(
          member === "select" || member === "claim" ? [] : [`release:bad:${status}`]
        )
      })
    }
  }

  it("isolates an execution identity conflict with its registered fault detail", async () => {
    const { note, tape } = recorder()
    const conflict = new FlowEngine.ExecutionIdentityConflict({
      executionId: "sweep/bad",
      field: "capabilities",
      expected: "wide",
      actual: "narrow",
      message: "live execution differs"
    })
    const child = Burndown.child({
      execute: ({ issue }: { readonly issue: string }) => issue === "bad" ? Effect.die(conflict) : Effect.succeed(issue)
    }, ({ item }: Burndown.ItemArgs<unknown, Issue>) => ({ issue: item.id }))
    const result = await runRound({ items: items("bad", "sibling") }, { ...baseOptions(note), work: child })
    expect(result.rows[0]).toMatchObject({ status: "failed" })
    expect(result.rows[0]!.detail).toContain(Fault.of(conflict).tag)
    expect(result.rows[0]!.detail).toContain("bug")
    expect(result.rows[1]).toMatchObject({ status: "landed" })
    expect(tape.filter((entry) => entry.startsWith("release:"))).toHaveLength(2)
  })

  it("propagates typed Stop and stops admitting further items", async () => {
    const { note, tape } = recorder()
    const stop = new Burndown.Stop({ message: "workspace unavailable" })
    const exit = await Effect.runPromiseExit(Burndown.round({ input: null, round: 0, items: items("stop", "later") }, {
      ...baseOptions(note),
      concurrency: 1,
      work: () => Effect.fail(stop)
    }))
    expect(exit).toEqual(Exit.fail(stop))
    expect(tape).not.toContain("claim:later")
    expect(tape.filter((entry) => entry.startsWith("release:stop:"))).toHaveLength(1)
  })

  it("requeues infra failures three times by default, then settles failed across rounds", async () => {
    Fault.register("BurndownTestInfra", "infra")
    const { note, tape } = recorder()
    let rows: ReadonlyArray<Burndown.Row> = []
    for (let round = 0; round < 4; round++) {
      const result = await runRound({ items: items("outage", "healthy"), rows, round }, {
        ...baseOptions(note),
        work: ({ item }) =>
          item.id === "outage"
            ? Effect.fail({ _tag: "BurndownTestInfra", message: "DNS unavailable" })
            : Effect.succeed("ok")
      })
      const outage = result.rows.find((row) => row.id === "outage")!
      expect(outage).toMatchObject({ status: round < 3 ? "requeued" : "failed", requeues: Math.min(round + 1, 3) })
      expect(outage.detail).toContain("DNS unavailable")
      rows = result.rows
    }
    expect(tape.filter((entry) => entry.startsWith("release:outage:"))).toEqual([
      "release:outage:requeued",
      "release:outage:requeued",
      "release:outage:requeued",
      "release:outage:failed"
    ])
  })

  for (const maxRequeues of [0, 1, 5]) {
    it(`honors maxRequeues=${maxRequeues} at the persisted boundary`, async () => {
      Fault.register("BurndownTestInfra", "infra")
      const { note } = recorder()
      for (const spent of [Math.max(0, maxRequeues - 1), maxRequeues]) {
        const result = await runRound({
          items: items("outage"),
          rows: [{ id: "outage", status: "requeued", detail: "previous", requeues: spent }]
        }, {
          ...baseOptions(note),
          maxRequeues,
          claim: () => Effect.fail({ _tag: "BurndownTestInfra", message: "claims unreachable" })
        })
        expect(result.rows[0]).toMatchObject({
          status: spent < maxRequeues ? "requeued" : "failed",
          requeues: spent < maxRequeues ? spent + 1 : spent
        })
      }
    })
  }
})

describe("Burndown retry and Stop boundaries", () => {
  const infra = { _tag: "BurndownTestInfra", message: "network unavailable" }
  Fault.register("BurndownTestInfra", "infra")
  it("keeps a landed item landed when its release fails infra or dies", async () => {
    for (
      const [release, message] of [
        [Effect.fail(infra), "network unavailable"],
        [Effect.die(new Error("label api exploded")), "label api exploded"]
      ] as const
    ) {
      const { note, tape } = recorder()
      const result = await runRound({ items: items("bad", "good") }, {
        ...baseOptions(note),
        land: ({ item }) => note(`land:${item.id}`),
        release: ({ item }) => item.id === "bad" ? release : Effect.void
      })
      expect(result.rows[0]).toMatchObject({ id: "bad", status: "landed" })
      expect(result.rows[0]).not.toHaveProperty("requeues")
      expect(result.rows[0]!.detail).toContain(`release: ${message}`)
      expect(result.rows[1]).toMatchObject({ id: "good", status: "landed" })
      expect(tape).toContain("land:bad")
    }
  })
  it("requeues an item that did not land when its release fails infra", async () => {
    const { note } = recorder()
    const result = await runRound({ items: items("a") }, {
      ...baseOptions(note),
      work: () => Effect.fail({ _tag: "BurndownTestRefusal", message: "boom" }),
      release: () => Effect.fail(infra)
    })
    expect(result.rows[0]).toMatchObject({ status: "requeued", requeues: 1 })
    expect(result.rows[0]!.detail).toContain("work: boom; release: network unavailable")
  })
  it("fails an item that did not land when its release dies", async () => {
    const { note } = recorder()
    const result = await runRound({ items: items("a") }, {
      ...baseOptions(note),
      work: () => Effect.fail(infra),
      release: () => Effect.die(new Error("label api exploded"))
    })
    expect(result.rows[0]).toMatchObject({ status: "failed", requeues: 1 })
    expect(result.rows[0]!.detail).toContain("work: network unavailable; release: label api exploded")
  })
  for (const stage of ["select", "land"] as const) {
    it(`counts ${stage} infra once and keeps siblings`, async () => {
      const { note } = recorder()
      const result = await runRound({ items: items("bad", "good") }, {
        ...baseOptions(note),
        select: ({ item }) =>
          item.id === "bad" && stage === "select" ? Effect.fail(infra) : Effect.succeed(Burndown.ours),
        land: ({ item }) => item.id === "bad" && stage === "land" ? Effect.fail(infra) : Effect.void
      })
      expect(result.rows[0]).toMatchObject({ status: "requeued", requeues: 1 })
      expect(result.rows[1]).toMatchObject({ status: "landed" })
    })
  }
  it("counts one requeue per row when work and release both fail infra", async () => {
    const { note } = recorder()
    const result = await runRound({
      items: items("a"),
      rows: [{ id: "a", status: "requeued", detail: "old", requeues: 2 }]
    }, {
      ...baseOptions(note),
      work: () => Effect.fail(infra),
      release: () => Effect.fail(infra)
    })
    expect(result.rows[0]).toMatchObject({ status: "requeued", requeues: 3 })
    expect(result.rows[0]!.detail).toContain("work: network unavailable; release: network unavailable")
  })
  for (const stage of ["work", "select"] as const) {
    it(`carries ${stage} counts through the real lineage until cap exhaustion`, async () => {
      const RetryDispatch = Burndown.dispatch(`burndown-test/retry-${stage}`)
      const attempts: Array<number> = []
      const { note } = recorder()
      const layers = [
        Discover.toLayer(() => Effect.succeed(items("a"))),
        Burndown.layer(RetryDispatch, {
          ...baseOptions(note),
          select: ({ round }) => {
            if (stage === "select") {
              attempts.push(round)
              return Effect.fail(infra)
            }
            return Effect.succeed(Burndown.ours)
          },
          work: ({ round }) => {
            attempts.push(round)
            return Effect.fail(infra)
          }
        })
      ]
      const burndown = Burndown.make({ discover: Discover, dispatch: RetryDispatch, maxRounds: 10 })
      if (stage === "work") {
        const result = await settle(burndown, { input: null }, layers)
        expect(attempts).toEqual([0, 1, 2, 3])
        expect(result.rows[0]).toMatchObject({ status: "failed", requeues: 3 })
        expect(result.stopped).toBe("drained")
        return
      }
      // A selection that fails for good launches nothing: the lineage stops
      // with the cause instead of reporting the backlog drained.
      const exit = await settleExit(burndown, { input: null }, layers)
      expect(attempts).toEqual([0, 1, 2, 3])
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const error = exit.cause.reasons.find((reason) => reason._tag === "Fail")
        expect(error?._tag === "Fail" ? (error.error as Burndown.Stop).message : "").toContain(
          "a: select: network unavailable"
        )
      }
    })
  }
  for (const stage of ["select", "claim", "land", "release", "capacity"] as const) {
    it(`propagates typed Stop from ${stage}`, async () => {
      const { note, tape } = recorder()
      const stop = new Burndown.Stop({ message: `${stage} stopped` })
      const exit = await Effect.runPromiseExit(
        Burndown.round({ input: null, round: 0, items: items("a", "b"), slots: 1 }, {
          ...baseOptions(note),
          concurrency: 1,
          select: () => stage === "select" ? Effect.fail(stop) : Effect.succeed(Burndown.ours),
          claim: ({ item }) => stage === "claim" ? Effect.fail(stop) : note(`claim:${item.id}`),
          land: () => stage === "land" ? Effect.fail(stop) : Effect.void,
          release: ({ item }) =>
            Effect.andThen(note(`release:${item.id}`), stage === "release" ? Effect.fail(stop) : Effect.void),
          capacity: () => stage === "capacity" ? Effect.fail(stop) : Effect.succeed(Burndown.exhausted("no capacity"))
        })
      )
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(exit.cause.reasons.some((reason) => reason._tag === "Fail" && reason.error === stop)).toBe(true)
      }
      expect(tape).not.toContain("claim:b")
    })
  }
  it("isolates Stop on the defect channel", async () => {
    const { note } = recorder()
    const result = await runRound({ items: items("bad", "good") }, {
      ...baseOptions(note),
      work: ({ item }) =>
        item.id === "bad" ? Effect.die(new Burndown.Stop({ message: "thrown Stop" })) : Effect.succeed("ok")
    })
    expect(result.rows[0]).toMatchObject({ status: "failed" })
    expect(result.rows[0]!.detail).toContain("bug")
    expect(result.rows[1]).toMatchObject({ status: "landed" })
  })
  it("refuses invalid caps and carried evidence before members run", async () => {
    for (const maxRequeues of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "3"]) {
      expect(await refusedRound({}, { maxRequeues })).toMatchObject({ code: "invalid_decorator" })
    }
    for (
      const rows of [
        "bad",
        null,
        [{}],
        [{ id: "a", status: "invalid", detail: "" }],
        ...[-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, "1"].map((
          requeues
        ) => [{ id: "a", status: "requeued", detail: "", requeues }])
      ]
    ) {
      expect(await refusedRound({ rows })).toMatchObject({ code: "invalid_input" })
    }
  })
})

it("isolates detail throws without a landing member and keeps carried retry counts on success", async () => {
  const { note, tape } = recorder()
  const result = await runRound({
    items: items("bad", "good"),
    rows: [{ id: "good", status: "requeued", detail: "outage", requeues: 2 }]
  }, {
    ...baseOptions(note),
    work: ({ item }) => Effect.succeed(item.id),
    detail: (value: string) => {
      if (value === "bad") throw new Error("render failed")
      return value
    }
  })
  expect(result.rows[0]).toMatchObject({ status: "failed" })
  expect(result.rows[0]!.detail).toContain("detail: render failed")
  expect(result.rows[1]).toMatchObject({ status: "landed", detail: "good", requeues: 2 })
  expect(tape.filter((entry) => entry.startsWith("release:")).sort()).toEqual([
    "release:bad:failed",
    "release:good:landed"
  ])
})

it("propagates Stop from the cancellation lookup while releasing acquired claims", async () => {
  const { note, tape } = recorder()
  const stop = new Burndown.Stop({ message: "cancel lookup stopped" })
  const exit = await Effect.runPromiseExit(Burndown.round({ input: null, round: 0, items: items("a") }, {
    ...baseOptions(note),
    work: () => Effect.interrupt,
    cancelled: () => Effect.fail(stop)
  }))
  expect(exit).toEqual(Exit.fail(stop))
  expect(tape).toContain("release:a:failed")
})

it("isolates failures with throwing message, string conversion, and tag access", async () => {
  const unreadable = Object.defineProperty({}, "message", {
    get: () => {
      throw new Error("message getter")
    }
  })
  const unprintable = {
    toString: () => {
      throw new Error("string conversion")
    }
  }
  const proxy = new Proxy({}, {
    get: () => {
      throw new Error("proxy get")
    },
    getOwnPropertyDescriptor: () => {
      throw new Error("proxy descriptor")
    }
  })
  for (const failure of [unreadable, unprintable, proxy]) {
    const { note, tape } = recorder()
    const result = await runRound({ items: items("bad", "good") }, {
      ...baseOptions(note),
      work: ({ item }) => item.id === "bad" ? Effect.fail(failure) : Effect.succeed("ok")
    })
    expect(result.rows[0]).toMatchObject({ status: "failed", detail: "work: unrenderable failure" })
    expect(result.rows[1]).toMatchObject({ status: "landed" })
    expect(tape.filter((entry) => entry.startsWith("release:"))).toHaveLength(2)
  }
})

it("records an undefined typed work failure and isolates cancellation lookup defects", async () => {
  const { note } = recorder()
  const result = await runRound({ items: items("undefined", "cancel", "good") }, {
    ...baseOptions(note),
    work: ({ item }) =>
      item.id === "undefined" ? Effect.fail(undefined) : item.id === "cancel" ? Effect.interrupt : Effect.succeed("ok"),
    cancelled: () => Effect.die(new Error("lookup defect"))
  })
  expect(result.rows.map((row) => row.status)).toEqual(["failed", "failed", "landed"])
  expect(result.rows[1]!.detail).toContain("lookup defect")
})

for (const stopped of ["cancelled", "release"] as const) {
  it(`finishes every open claim when ${stopped} reports Stop during interruption cleanup`, async () => {
    const { note, tape } = recorder()
    const ready = await Effect.runPromise(Deferred.make<void>())
    const stop = new Burndown.Stop({ message: "cleanup stopped" })
    let started = 0
    const exit = await Effect.runPromise(Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(Burndown.round({ input: null, round: 0, items: items("a", "b") }, {
        ...baseOptions(note),
        work: () =>
          Effect.gen(function*() {
            started++
            if (started === 2) yield* Deferred.succeed(ready, undefined)
            return yield* Effect.never
          }),
        cancelled: () => stopped === "cancelled" ? Effect.fail(stop) : Effect.succeed(false),
        release: ({ item, status }) =>
          Effect.andThen(
            note(`cleanup:${item.id}:${status}`),
            item.id === "a" && stopped === "release" ? Effect.fail(stop) : Effect.void
          )
      }))
      yield* Deferred.await(ready)
      yield* Fiber.interrupt(fiber)
      return yield* Fiber.await(fiber)
    }))
    expect(Exit.hasInterrupts(exit)).toBe(true)
    expect(tape.filter((entry) => entry.startsWith("cleanup:")).sort()).toEqual([
      `cleanup:a:${stopped === "cancelled" ? "failed" : "requeued"}`,
      `cleanup:b:${stopped === "cancelled" ? "failed" : "requeued"}`
    ])
  })
}

for (const status of ["landed", "failed", "requeued"] as const) {
  it(`preserves a settled ${status} row when Stop arrives before its queued release starts`, async () => {
    const releases: Array<{ id: string; status: Burndown.Status; detail: string }> = []
    Fault.register("BurndownSettledInfra", "infra")
    const stop = new Burndown.Stop({ message: "round stopped" })
    const exit = await Effect.runPromiseExit(
      Burndown.round({ input: null, round: 0, items: items("settled", "pending") }, {
        ...baseOptions(() => Effect.void),
        work: (
          { item }
        ): Effect.Effect<string, string | Burndown.Stop | { readonly _tag: string; readonly message: string }> => {
          if (item.id === "pending") return Effect.fail(stop)
          return status === "failed"
            ? Effect.fail("checks red")
            : status === "requeued"
            ? Effect.fail({ _tag: "BurndownSettledInfra", message: "offline" })
            : Effect.succeed("merged")
        },
        detail: (output) => output,
        release: ({ item, status, detail }) =>
          Effect.sync(() => {
            releases.push({ id: item.id, status, detail })
          })
      }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, Number.MAX_SAFE_INTEGER))
    )
    expect(Exit.isFailure(exit)).toBe(true)
    expect(releases.filter(({ id }) => id === "settled")).toEqual([{
      id: "settled",
      status,
      detail: status === "failed" ? "work: checks red" : status === "requeued" ? "work: offline" : "merged"
    }])
    expect(releases.filter(({ id }) => id === "pending")).toEqual([{
      id: "pending",
      status: "failed",
      detail: "round died"
    }])
  })

  it(`preserves a settled ${status} row queued behind a slow release when the round is interrupted`, async () => {
    const releases: Array<{ id: string; status: Burndown.Status; detail: string }> = []
    Fault.register("BurndownSettledInfra", "infra")
    const exit = await Effect.runPromise(Effect.gen(function*() {
      const releaseStarted = yield* Deferred.make<void>()
      const finishRelease = yield* Deferred.make<void>()
      const pendingStarted = yield* Deferred.make<void>()
      const pendingInterrupted = yield* Deferred.make<void>()
      const fiber = yield* Effect.forkChild(
        Burndown.round({ input: null, round: 0, items: items("blocker", "settled", "pending") }, {
          ...baseOptions(() => Effect.void),
          concurrency: 1,
          work: ({ item }): Effect.Effect<string, string | { readonly _tag: string; readonly message: string }> => {
            if (item.id === "blocker") return Effect.succeed("blocker")
            if (item.id === "pending") {
              return Effect.andThen(Deferred.succeed(pendingStarted, undefined), Effect.never).pipe(
                Effect.onInterrupt(() => Deferred.succeed(pendingInterrupted, undefined))
              )
            }
            return Effect.gen(function*() {
              yield* Deferred.await(releaseStarted)
              if (status === "failed") return yield* Effect.fail("checks red")
              if (status === "requeued") {
                return yield* Effect.fail({ _tag: "BurndownSettledInfra", message: "offline" })
              }
              return "merged"
            })
          },
          detail: (output) => output,
          release: ({ item, status, detail }) =>
            Effect.gen(function*() {
              releases.push({ id: item.id, status, detail })
              if (item.id === "blocker") {
                yield* Deferred.succeed(releaseStarted, undefined)
                yield* Deferred.await(finishRelease)
              }
            })
        })
      )
      // Starting the next item proves the previous row and queued release exist.
      // Hold the only releaser until cancellation reaches the unfinished work.
      yield* Deferred.await(pendingStarted)
      const cancelled = yield* Effect.forkChild(Fiber.interrupt(fiber))
      yield* Deferred.await(pendingInterrupted)
      yield* Deferred.succeed(finishRelease, undefined)
      yield* Fiber.join(cancelled)
      return yield* Fiber.await(fiber)
    }))
    expect(Exit.hasInterrupts(exit)).toBe(true)
    expect(releases.filter(({ id }) => id === "settled")).toEqual([{
      id: "settled",
      status,
      detail: status === "failed" ? "work: checks red" : status === "requeued" ? "work: offline" : "merged"
    }])
    expect(releases.filter(({ id }) => id === "blocker")).toEqual([{
      id: "blocker",
      status: "landed",
      detail: "blocker"
    }])
    expect(releases.filter(({ id }) => id === "pending")).toEqual([{
      id: "pending",
      status: "requeued",
      detail: "round interrupted"
    }])
  })
}
