import { Effect, Option, Stream } from "effect"
import { describe, expect, test } from "vitest"
import { Outbox } from "../src/index.ts"
import { memoryStorage, note, withLogs } from "./fixtures.ts"
import { isolated, offline, program, scoped, until, world } from "./outboxProgram.ts"

// Storage that fails once, or holds a damaged support row, never stops the outbox: later writes are still admitted
// and sent, in this program and the next.

const lines = (logs: ReadonlyArray<{ readonly message: unknown }>, name: string) =>
  logs.filter(({ message }) => (message as Array<unknown>)[0] === name)

const counterOf = (storage: ReturnType<typeof memoryStorage>) => Number(storage.entries.get("outbox:admission-counter"))

const statusOf = (outbox: Outbox.Service) => Effect.map(Stream.runHead(outbox.status), Option.getOrThrow)

const writes = (storage: ReturnType<typeof memoryStorage>) =>
  [...storage.entries.keys()].filter((key) => key.startsWith("tx:"))

type Step = "deleting it" | "marking it" | "reading it to mark it"

/** A storage whose `step` on a stored write fails while `failing.now`. */
const faulty = (storage: ReturnType<typeof memoryStorage>, step: Step, failing: { now: boolean }) => {
  const blip = <A>(applies: boolean, action: () => Promise<A>) =>
    failing.now && applies ? Promise.reject(new DOMException("full", "QuotaExceededError")) : action()
  // The library reads a stored write by itself only to mark it; the outbox reads one under the write's lock.
  let locked = 0
  return {
    ...storage,
    withLock: <A>(name: string, action: () => Promise<A>) =>
      storage.withLock(name, async () => {
        locked++
        try {
          return await action()
        } finally {
          locked--
        }
      }),
    get: (key: string) =>
      blip(step === "reading it to mark it" && locked === 0 && key.startsWith("tx:"), () => storage.get(key)),
    set: (key: string, value: string) =>
      blip(step === "marking it" && key.startsWith("tx:"), () => storage.set(key, value)),
    delete: (key: string) => blip(step === "deleting it" && key.startsWith("tx:"), () => storage.delete(key))
  }
}

describe("a sent write the storage fails to retire", () => {
  for (const step of ["deleting it", "marking it", "reading it to mark it"] as const) {
    test(`keeps its answer when ${step} fails, and every later write is sent`, async () => {
      const storage = memoryStorage()
      const shared = world(storage)
      const failing = { now: false }
      const network = offline()
      await scoped(Effect.gen(function*() {
        const tab = yield* program({
          ...shared,
          online: network,
          storage: faulty(storage, step, failing),
          mutation: ({ idempotencyKey }) =>
            Effect.sync(() => {
              if (idempotencyKey === "a") failing.now = true
            })
        })
        const first = yield* tab.save(note("a", 1))
        yield* first.admitted
        const queued = yield* tab.save(note("b", 1))
        yield* queued.admitted
        network.connect()
        yield* first.settled.pipe(Effect.timeout(4_000))
        failing.now = false
        // One queued before the failure, and one made after it.
        yield* queued.settled.pipe(Effect.timeout(4_000))
        yield* (yield* tab.save(note("c", 1))).settled.pipe(Effect.timeout(4_000))
        yield* tab.outbox.retryNow
        yield* Effect.promise(() => until(() => expect(writes(storage)).toEqual([])))
        expect(yield* statusOf(tab.outbox)).toMatchObject({ leader: true, failing: null, held: false })
      }))
      expect(shared.sent).toEqual(["a", "b", "c"])
      // The next program finds nothing to send again.
      await scoped(Effect.gen(function*() {
        const tab = yield* program(shared)
        yield* (yield* tab.save(note("d", 1))).settled.pipe(Effect.timeout(4_000))
      }))
      expect(shared.sent).toEqual(["a", "b", "c", "d"])
    })
  }

  test("is neither sent again, held nor withdrawable while its copy stays, and is retired when the storage works", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const failing = { now: true }
    const { logs } = await withLogs(isolated(Effect.gen(function*() {
      const tab = yield* program({ ...shared, storage: faulty(storage, "deleting it", failing) })
      const write = yield* tab.save(note("a", 1))
      yield* write.settled.pipe(Effect.timeout(4_000))
      yield* Effect.promise(() => until(() => expect(storage.entries.has(`tx:${write.id}`)).toBe(true)))
      expect(yield* Effect.flip(tab.outbox.withdraw("a"))).toMatchObject({ reason: "gone" })
      // Still failing: the retry changes nothing, and the outbox goes on.
      yield* tab.outbox.retryNow
      yield* (yield* tab.save(note("b", 1))).settled.pipe(Effect.timeout(4_000))
      expect(writes(storage)).toHaveLength(2)
      failing.now = false
      yield* (yield* tab.save(note("c", 1))).settled.pipe(Effect.timeout(4_000))
      yield* Effect.promise(() => until(() => expect(writes(storage)).toEqual([])))
    })))
    expect(shared.sent).toEqual(["a", "b", "c"])
    const failures = lines(logs, "outbox couldn't retire a settled write")
    expect(failures).toHaveLength(2)
    expect(failures[0]).toMatchObject({ level: "Warn", annotations: { error: "QuotaExceededError" } })
    expect(JSON.stringify(failures)).not.toContain("full")
  })

  test("a refused write fails settled though its copy stays, and the next one is sent", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const failing = { now: true }
    await scoped(Effect.gen(function*() {
      const tab = yield* program({
        ...shared,
        storage: faulty(storage, "deleting it", failing),
        mutation: ({ idempotencyKey }) => idempotencyKey === "a" ? new Outbox.Refused({ status: 422 }) : Effect.void
      })
      const write = yield* tab.save(note("a", 1))
      expect(yield* Effect.flip(write.settled).pipe(Effect.timeout(4_000))).toMatchObject({
        cause: { name: "OutboxRefused" }
      })
      expect(yield* tab.notes.toArray).toEqual([])
      yield* (yield* tab.save(note("b", 1))).settled.pipe(Effect.timeout(4_000))
    }))
    expect(shared.sent).toEqual(["a", "b"])
  })
})

describe("a retry the storage fails to store", () => {
  for (const made of ["by this program", "before a restart"] as const) {
    test(`is still sent again, and holds back no later write, when it was made ${made}`, async () => {
      const storage = memoryStorage()
      const shared = world(storage)
      const failing = { now: false }
      if (made === "before a restart") {
        await scoped(Effect.gen(function*() {
          const tab = yield* program({ ...shared, online: offline() })
          yield* (yield* tab.save(note("a", 1))).admitted
        }))
      }
      await scoped(Effect.gen(function*() {
        const tab = yield* program({
          ...shared,
          storage: faulty(storage, "marking it", failing),
          mutation: () => {
            if (shared.sent.length > 1) return Effect.void
            failing.now = true
            return new Outbox.Retry({ status: 503 })
          }
        })
        if (made === "by this program") yield* tab.save(note("a", 1))
        yield* Effect.promise(() => until(() => expect(failing.now).toBe(true)))
        const [key] = writes(storage)
        yield* Effect.promise(() => storage.withLock(key!, async () => undefined))
        expect(JSON.parse(storage.entries.get(key!)!).retryCount).toBe(0)
        failing.now = false
        const next = yield* tab.save(note("b", 1))
        yield* next.settled.pipe(Effect.timeout(8_000))
        yield* Effect.promise(() => until(() => expect(writes(storage)).toEqual([])))
      }))
      expect(shared.sent).toEqual(["a", "a", "b"])
    }, 15_000)
  }
})

describe("a damaged support row", () => {
  for (
    const [row, key, value] of [
      ["held", "outbox:held", "{not json"],
      ["held", "outbox:held", "{}"],
      ["held", "outbox:held", "[1]"],
      ["order", "outbox:admission-migration", "{not json"],
      ["order", "outbox:admission-migration", "[{\"key\":\"tx:a\"}]"],
      ["order", "outbox:admission-migration", "[null]"],
      ["counter", "outbox:admission-counter", "1.5"],
      ["counter", "outbox:admission-counter", "-1"],
      ["counter", "outbox:admission-counter", "invalid"]
    ] as const
  ) {
    test(`${row} ${value} is rebuilt: stored and new writes are sent in order`, async () => {
      const storage = memoryStorage()
      const shared = world(storage)
      await scoped(Effect.gen(function*() {
        const tab = yield* program({ ...shared, online: offline() })
        yield* (yield* tab.save(note("a", 1))).admitted
        yield* (yield* tab.save(note("b", 1))).admitted
      }))
      const last = counterOf(storage)
      storage.entries.set(key, value)
      const network = offline()
      const { logs } = await withLogs(isolated(Effect.gen(function*() {
        const tab = yield* program({ ...shared, online: network })
        const write = yield* tab.save(note("c", 1))
        yield* write.admitted.pipe(Effect.timeout(4_000))
        network.connect()
        yield* write.settled.pipe(Effect.timeout(4_000))
      })))
      expect(shared.sent).toEqual(["a", "b", "c"])
      expect(lines(logs, "outbox support row rebuilt")).toMatchObject([{ level: "Warn", annotations: { row } }])
      expect(counterOf(storage)).toBeGreaterThan(last)
      expect(storage.entries.has("outbox:held")).toBe(false)
      expect(storage.entries.has("outbox:admission-migration")).toBe(false)
    })
  }

  test("a counter damaged mid-session refuses one write, and the next is admitted after every stored one", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const network = offline()
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: network })
      yield* (yield* tab.save(note("a", 1))).admitted
      const last = counterOf(storage)
      storage.entries.set("outbox:admission-counter", "invalid")
      const refused = yield* tab.save(note("b", 1))
      expect(yield* Effect.flip(refused.admitted)).toMatchObject({ reason: "storage" })
      expect(yield* Effect.flip(refused.settled)).toMatchObject({ _tag: "TransactionFailed" })
      expect((yield* tab.notes.toArray).map(({ id }) => id)).toEqual(["a"])
      const next = yield* tab.save(note("c", 1))
      yield* next.admitted.pipe(Effect.timeout(4_000))
      expect(counterOf(storage)).toBeGreaterThan(last)
      network.connect()
      yield* next.settled.pipe(Effect.timeout(4_000))
    }))
    expect(shared.sent).toEqual(["a", "c"])
  })

  test("a damaged list of writes taken back reads as none", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    storage.entries.set("outbox:withdrawn", "{not json")
    const network = offline()
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: network })
      const write = yield* tab.save(note("a", 1))
      yield* write.admitted
      // Another tab sent it and deleted it.
      storage.entries.delete(`tx:${write.id}`)
      network.connect()
      yield* write.settled.pipe(Effect.timeout(4_000))
    }))
    expect(shared.sent).toEqual([])
  })
})
