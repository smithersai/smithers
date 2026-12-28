import { Deferred, Effect, Metric, Option, Schema, Stream } from "effect"
import { describe, expect, test } from "vitest"
import { Migrations, Outbox } from "../src/index.ts"
import { memoryStorage, Note, note, withLogs } from "./fixtures.ts"
import { election, isolated, offline, program, scoped, until, world } from "./outboxProgram.ts"

// A write another tab took back, or an older build's tab parked, while this one still holds it: it is sent, or its
// waiter hears that it wasn't. `settled` never succeeds for a write no server got.

const Before = Schema.Struct({ id: Schema.String, text: Schema.String })
const outboxOf = (payload: Migrations.Payload<any>) =>
  Migrations.outbox(Migrations.registry({ stores: [], outbox: { payloads: [payload], mutations: ["save"] } }))
const older = outboxOf(Migrations.payload({ key: "notes", versions: [Before] }))
const newer = outboxOf(Migrations.payload({
  key: "notes",
  versions: [Before, Note],
  migrations: [Migrations.step(Before, Note, (row) => ({ ...row, n: 0 }))]
}))

const supportRows = ["outbox:admission-counter", "outbox:withdrawn"]
const stored = (storage: ReturnType<typeof memoryStorage>) =>
  [...storage.entries.keys()].filter((key) => !supportRows.includes(key))

const restored = Metric.value(
  Metric.withAttributes(Outbox.carried, { name: "save", outcome: "restored", reason: "newer" })
)

const withdrawnElsewhere = { _tag: "TransactionFailed", cause: { name: "OutboxWithdrawn" } }

/** Parks a stored write under `reason`, as another tab does. */
const park = (storage: ReturnType<typeof memoryStorage>, id: string, reason: string) => {
  storage.entries.set(
    `parked:${id}`,
    JSON.stringify({ reason, name: "save", write: storage.entries.get(`tx:${id}`)! })
  )
  storage.entries.delete(`tx:${id}`)
}

describe("a write an older build's tab parked because this build is newer", () => {
  test("is sent once by the tab that still holds it, and its row stays until then", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const network = offline()
    const { logs, result } = await withLogs(isolated(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: network, upgrade: newer })
      const write = yield* tab.save(note("a", 1))
      yield* write.admitted
      yield* Effect.scoped(program({ ...shared, notes: `${shared.notes}-older`, online: offline(), upgrade: older }))
      expect(stored(storage)).toEqual([`parked:${write.id}`])
      network.connect()
      yield* write.settled.pipe(Effect.timeout(4_000))
      return (yield* restored).count
    })))
    expect(shared.sent).toEqual(["a"])
    expect(stored(storage)).toEqual([])
    expect(result).toBe(1)
    const line = logs.find(({ message }) => (message as Array<unknown>)[0] === "outbox write restored")
    expect(line).toMatchObject({ level: "Info", annotations: { name: "save", reason: "newer" } })
  })

  test("is sent once by the next start of the newer build", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: offline(), upgrade: newer })
      yield* (yield* tab.save(note("a", 1))).admitted
    }))
    await scoped(program({ ...shared, upgrade: older }))
    expect(stored(storage)).toEqual([expect.stringMatching(/^parked:/)])
    const count = await scoped(Effect.gen(function*() {
      const { outbox } = yield* program({ ...shared, upgrade: newer })
      yield* Effect.promise(() => until(() => expect(shared.sent).toEqual(["a"])))
      yield* Effect.promise(() => until(() => expect(stored(storage)).toEqual([])))
      expect(yield* outbox.parked).toEqual([])
      return (yield* restored).count
    }))
    expect(count).toBe(1)
    expect(shared.sent).toEqual(["a"])
  })

  test("comes back as this build's write when a still older payload was parked", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: offline(), upgrade: newer })
      const write = yield* tab.save(note("a", 1))
      yield* write.admitted
      const row = JSON.parse(storage.entries.get(`tx:${write.id}`)!)
      delete row.mutations[0].modified.n
      delete row.mutations[0].changes.n
      row.metadata.versions = { notes: 1 }
      storage.entries.set(`tx:${write.id}`, JSON.stringify(row))
      park(storage, write.id, "newer")
    }))
    await scoped(Effect.gen(function*() {
      const { notes } = yield* program({ ...shared, online: offline(), upgrade: newer })
      expect(yield* notes.toArray).toMatchObject([note("a", 0)])
    }))
  })

  test("stays parked while this build can't send it, and one parked for its content always stays", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: offline(), upgrade: newer })
      yield* (yield* tab.save(note("a", 1))).admitted
      yield* (yield* tab.save(note("b", 2))).admitted
      const [a, b] = stored(storage).map((key) => key.slice("tx:".length))
      park(storage, a!, "newer")
      park(storage, b!, "negative")
    }))
    const before = new Map(storage.entries)
    // Without the newer build's payload the first stays; the second was parked for its content.
    await scoped(Effect.gen(function*() {
      const { outbox } = yield* program({ ...shared, upgrade: older })
      expect((yield* outbox.parked).map(({ reason }) => reason).sort()).toEqual(["negative", "newer"])
    }))
    expect(storage.entries).toEqual(before)
    expect(shared.sent).toEqual([])
  })

  test("a storage that can't restore it leaves it parked for the next start", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: offline(), upgrade: newer })
      yield* (yield* tab.save(note("a", 1))).admitted
      park(storage, stored(storage)[0]!.slice("tx:".length), "newer")
    }))
    const { logs } = await withLogs(isolated(Effect.gen(function*() {
      const { outbox } = yield* program({
        ...shared,
        storage: { ...storage, set: () => Promise.reject(new DOMException("full", "QuotaExceededError")) },
        upgrade: newer
      })
      expect(yield* outbox.parked).toHaveLength(1)
    })))
    expect(logs.map(({ message, annotations }) => [(message as Array<unknown>)[0], annotations])).toContainEqual([
      "outbox couldn't upgrade its writes",
      { error: "QuotaExceededError" }
    ])
    expect(shared.sent).toEqual([])
  })
})

describe("a write parked or taken back while this tab still holds it", () => {
  test("fails settled and rolls its row back when it was parked for its content", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const network = offline()
    const count = await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: network, upgrade: newer })
      const write = yield* tab.save(note("a", 1))
      yield* write.admitted
      park(storage, write.id, "decode")
      network.connect()
      expect(yield* Effect.flip(write.settled).pipe(Effect.timeout(4_000))).toMatchObject(withdrawnElsewhere)
      expect(yield* tab.notes.toArray).toEqual([])
      expect((yield* tab.outbox.parked).map(({ rows }) => rows)).toEqual([[note("a", 1)]])
      // The next write goes through: one taken back stops nothing.
      yield* (yield* tab.save(note("b", 2))).settled.pipe(Effect.timeout(4_000))
      return (yield* Metric.value(Metric.withAttributes(Outbox.attempts, { name: "save", outcome: "withdrawn" }))).count
    }))
    expect(shared.sent).toEqual(["b"])
    expect(count).toBe(1)
  })

  test("without an upgrade, a parked write fails settled too", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const network = offline()
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: network })
      const write = yield* tab.save(note("a", 1))
      yield* write.admitted
      park(storage, write.id, "newer")
      network.connect()
      expect(yield* Effect.flip(write.settled).pipe(Effect.timeout(4_000))).toMatchObject(withdrawnElsewhere)
    }))
    expect(shared.sent).toEqual([])
  })

  for (const how of ["withdraw", "handoff", "discard", "a feature's handler"] as const) {
    test(`fails settled when another tab took it back by ${how}`, async () => {
      const storage = memoryStorage()
      const shared = world(storage)
      const network = offline()
      const first = election()
      await scoped(Effect.gen(function*() {
        const tab = yield* program({ ...shared, leader: first.leader, online: network })
        const write = yield* tab.save(note("a", 1))
        yield* write.admitted
        first.lead(false)
        if (how === "discard" || how === "a feature's handler") park(storage, write.id, "decode")
        yield* Effect.scoped(Effect.gen(function*() {
          const { outbox } = yield* program({
            ...shared,
            notes: `${shared.notes}-other`,
            online: offline(),
            ...(how === "a feature's handler" ? { parked: { save: () => Effect.succeed(true) } } : {})
          })
          if (how === "withdraw") yield* outbox.withdraw("a")
          if (how === "handoff") yield* outbox.handoff("a", Effect.void)
          if (how === "discard") yield* outbox.discard(write.id)
          yield* Effect.promise(() => until(() => expect(stored(storage)).toEqual([])))
        }))
        expect(JSON.parse(storage.entries.get("outbox:withdrawn")!)).toEqual([write.id])
        network.connect()
        first.lead(true)
        expect(yield* Effect.flip(write.settled).pipe(Effect.timeout(4_000))).toMatchObject(withdrawnElsewhere)
        expect(yield* tab.notes.toArray).toEqual([])
      }))
      expect(shared.sent).toEqual([])
    })
  }

  test("a write taken back by the tab that made it leaves nothing behind", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: offline() })
      yield* (yield* tab.save(note("a", 1))).admitted
      yield* tab.outbox.withdraw("a")
      yield* (yield* tab.save(note("b", 1))).admitted
      yield* tab.outbox.handoff("b", Effect.void)
    }))
    expect([...storage.entries.keys()]).toEqual(["outbox:admission-counter"])
  })

  test("remembers the 256 writes taken back last", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const earlier = Array.from({ length: 256 }, (_, index) => `earlier-${index}`)
    storage.entries.set("outbox:withdrawn", JSON.stringify(earlier))
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: offline() })
      yield* (yield* tab.save(note("a", 1))).admitted
    }))
    const id = stored(storage)[0]!.slice("tx:".length)
    await scoped(Effect.gen(function*() {
      const { outbox } = yield* program({ ...shared, online: offline() })
      yield* outbox.withdraw("a")
    }))
    expect(JSON.parse(storage.entries.get("outbox:withdrawn")!)).toEqual([...earlier.slice(1), id])
  })

  test("a withdrawal the storage refuses is forgotten, and the restored write is sent", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: offline() })
      yield* (yield* tab.save(note("a", 1))).admitted
    }))
    const network = offline()
    let refuse = false
    await scoped(Effect.gen(function*() {
      const { notes, outbox } = yield* program({
        ...shared,
        online: network,
        storage: {
          ...storage,
          delete: (key) => refuse && key.startsWith("tx:") ? Promise.reject(new Error("blocked")) : storage.delete(key)
        }
      })
      refuse = true
      expect(yield* Effect.flip(outbox.withdraw("a"))).toMatchObject({ reason: "storage" })
      expect(storage.entries.has("outbox:withdrawn")).toBe(false)
      expect(yield* notes.toArray).toMatchObject([note("a", 1)])
      refuse = false
      network.connect()
      yield* Effect.promise(() => until(() => expect(stored(storage)).toEqual([])))
    }))
    expect(shared.sent).toEqual(["a"])
  })

  for (const reason of ["newer", "decode"] as const) {
    test(`a copy parked as ${reason} that can't be read at first never reads as sent`, async () => {
      const storage = memoryStorage()
      const shared = world(storage)
      const network = offline()
      let unreadable = 0
      await scoped(Effect.gen(function*() {
        const tab = yield* program({
          ...shared,
          online: network,
          upgrade: newer,
          storage: {
            ...storage,
            get: (key) =>
              unreadable > 0 && key.startsWith("parked:") && unreadable-- > 0
                ? Promise.reject(new Error("blip"))
                : storage.get(key)
          }
        })
        const write = yield* tab.save(note("a", 1))
        yield* write.admitted
        park(storage, write.id, reason)
        unreadable = 1
        network.connect()
        yield* Effect.promise(() => until(() => expect(unreadable).toBe(0)))
        expect(shared.sent).toEqual([])
        const settled = yield* Effect.exit(write.settled).pipe(Effect.timeout(8_000))
        // Back in the queue, it is sent on its next attempt. Parked for its content, it never is.
        expect(settled._tag).toBe(reason === "newer" ? "Success" : "Failure")
        expect((yield* tab.outbox.parked).map((parked) => parked.reason)).toEqual(reason === "newer" ? [] : ["decode"])
      }))
      expect(shared.sent).toEqual(reason === "newer" ? ["a"] : [])
    }, 15_000)
  }

  test("one an older tab parks while this tab sends it isn't left as unsent", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const tab = yield* program({
        ...shared,
        upgrade: newer,
        mutation: () => Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release))
      })
      const write = yield* tab.save(note("a", 1))
      yield* Deferred.await(entered)
      park(storage, write.id, "newer")
      yield* Deferred.succeed(release, undefined)
      yield* write.settled.pipe(Effect.timeout(4_000))
      yield* Effect.promise(() => until(() => expect(stored(storage)).toEqual([])))
      expect(yield* tab.outbox.parked).toEqual([])
    }))
    expect(shared.sent).toEqual(["a"])
  })
})

describe("a sent write", () => {
  // A host can tell its other tabs of each deletion, and each tab then reads the whole storage.
  test.each([["with an upgrade", newer], ["without one", undefined]] as const)(
    "is deleted from the storage once, %s",
    async (_, upgrade) => {
      const storage = memoryStorage()
      const deleted: Array<string> = []
      await scoped(Effect.gen(function*() {
        const tab = yield* program({
          ...world(storage),
          ...(upgrade === undefined ? {} : { upgrade }),
          storage: { ...storage, delete: (key) => (deleted.push(key), storage.delete(key)) }
        })
        const write = yield* tab.save(note("a", 1))
        yield* write.settled
        expect(deleted.filter((key) => key.endsWith(write.id))).toEqual([`tx:${write.id}`])
      }))
      expect(stored(storage)).toEqual([])
    }
  )
})

describe("a handoff whose stored write can't be deleted", () => {
  const recipient = Effect.die("recipient must not run")
  const faulty = (storage: ReturnType<typeof memoryStorage>, refuses: (key: string) => boolean) => ({
    ...storage,
    delete: (key: string) => refuses(key) ? Promise.reject(new Error("blocked")) : storage.delete(key)
  })

  for (
    const [deletes, refuses] of [
      ["its deletion only", (key: string) => key.startsWith("tx:")],
      ["every deletion", () => true]
    ] as const
  ) {
    test(`leaves it queued when the storage refuses ${deletes}, and sends it once online`, async () => {
      const storage = memoryStorage()
      const shared = world(storage)
      const network = offline()
      let refuse = false
      await scoped(Effect.gen(function*() {
        const tab = yield* program({
          ...shared,
          online: network,
          upgrade: newer,
          storage: faulty(storage, (key) => refuse && refuses(key))
        })
        const write = yield* tab.save(note("a", 1))
        yield* write.admitted
        refuse = true
        expect(yield* Effect.flip(tab.outbox.handoff("a", recipient))).toMatchObject({
          _tag: "NotWithdrawn",
          reason: "storage"
        })
        expect(yield* tab.notes.toArray).toMatchObject([note("a", 1)])
        expect(yield* tab.outbox.parked).toEqual([])
        refuse = false
        network.connect()
        yield* write.settled.pipe(Effect.timeout(4_000))
      }))
      expect(shared.sent).toEqual(["a"])
      expect(stored(storage)).toEqual([])
    })
  }

  test("leaves it queued for the next start, which sends it", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    await scoped(Effect.gen(function*() {
      let refuse = false
      const tab = yield* program({ ...shared, online: offline(), storage: faulty(storage, () => refuse) })
      yield* (yield* tab.save(note("a", 1))).admitted
      refuse = true
      expect(yield* Effect.flip(tab.outbox.handoff("a", recipient))).toMatchObject({ reason: "storage" })
    }))
    const offered: Array<string> = []
    const { logs } = await withLogs(isolated(Effect.gen(function*() {
      const tab = yield* program({
        ...shared,
        parked: { save: ({ id }) => Effect.sync(() => (offered.push(id), true)) }
      })
      yield* Effect.promise(() => until(() => expect(shared.sent).toEqual(["a"])))
      expect(yield* tab.outbox.parked).toEqual([])
      yield* Effect.promise(() => until(() => expect(stored(storage)).toEqual([])))
    })))
    expect(offered).toEqual([])
    expect(logs.map(({ message }) => (message as Array<unknown>)[0])).not.toContain("outbox parked write unreadable")
  })

  test("takes it back once a second handoff can delete it", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    const network = offline()
    let refuse = false
    const taken: Array<string> = []
    await scoped(Effect.gen(function*() {
      const tab = yield* program({ ...shared, online: network, storage: faulty(storage, () => refuse) })
      const write = yield* tab.save(note("a", 1))
      yield* write.admitted
      refuse = true
      expect(yield* Effect.flip(tab.outbox.handoff("a", recipient))).toMatchObject({ reason: "storage" })
      refuse = false
      yield* tab.outbox.handoff("a", Effect.sync(() => void taken.push("a")))
      expect(yield* Effect.flip(write.settled).pipe(Effect.timeout(4_000))).toMatchObject(withdrawnElsewhere)
      network.connect()
      yield* (yield* tab.save(note("b", 1))).settled.pipe(Effect.timeout(4_000))
    }))
    expect(taken).toEqual(["a"])
    expect(shared.sent).toEqual(["b"])
  })

  for (
    const [how, deletion] of [
      ["was deleted though the storage said it wasn't", "deletes"],
      ["can't be deleted, nor its parked copy undone", "refuses"]
    ] as const
  ) {
    test(`gives a write that ${how} to its feature once and never sends it`, async () => {
      const storage = memoryStorage()
      const shared = world(storage)
      const network = offline()
      let failing = false
      const taken: Array<string> = []
      await scoped(Effect.gen(function*() {
        const tab = yield* program({
          ...shared,
          online: network,
          storage: {
            ...storage,
            set: (key, value) =>
              failing && value.includes("unparked") ? Promise.reject(new Error("blocked")) : storage.set(key, value),
            delete: async (key) => {
              if (failing && deletion === "deletes") await storage.delete(key)
              if (failing) throw new Error("blocked")
              return storage.delete(key)
            }
          }
        })
        const write = yield* tab.save(note("a", 1))
        yield* write.admitted
        failing = true
        yield* tab.outbox.handoff("a", Effect.sync(() => void taken.push("a")))
        expect(yield* Effect.flip(write.settled).pipe(Effect.timeout(4_000))).toMatchObject(withdrawnElsewhere)
        expect(yield* tab.notes.toArray).toEqual([])
        failing = false
        network.connect()
        yield* tab.outbox.retryNow
        yield* (yield* tab.save(note("b", 1))).settled.pipe(Effect.timeout(4_000))
      }))
      expect(taken).toEqual(["a"])
      expect(shared.sent).toEqual(["b"])
    })
  }
})

describe("a parked write's handler", () => {
  test("that never answers holds back neither the outbox nor another feature's writes", async () => {
    const storage = memoryStorage()
    const shared = world(storage)
    for (const [id, name] of [["stuck", "slow"], ["waiting", "slow"], ["free", "quick"]] as const) {
      storage.entries.set(
        `parked:${id}`,
        JSON.stringify({ reason: "decode", name, write: JSON.stringify({ id, mutationFnName: name, mutations: [] }) })
      )
    }
    const asked: Array<string> = []
    await scoped(Effect.gen(function*() {
      const tab = yield* program({
        ...shared,
        parked: {
          slow: ({ id }) => Effect.andThen(Effect.sync(() => void asked.push(id)), Effect.never),
          quick: ({ id }) => Effect.sync(() => (asked.push(id), true))
        }
      }).pipe(Effect.timeout(4_000))
      yield* (yield* tab.save(note("a", 1))).settled.pipe(Effect.timeout(4_000))
      yield* Effect.promise(() => until(() => expect(storage.entries.has("parked:free")).toBe(false)))
      expect(Option.getOrThrow(yield* Stream.runHead(tab.outbox.status)).leader).toBe(true)
    }))
    expect(shared.sent).toEqual(["a"])
    // One feature's writes are offered in turn.
    expect(asked.sort()).toEqual(["free", "stuck"])
    expect(storage.entries.has("parked:stuck")).toBe(true)
    expect(storage.entries.has("parked:waiting")).toBe(true)
  })
})
