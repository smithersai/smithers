import { LiveQuery, Persistence } from "@smthrs/effect-tanstack-db"
import { createBrowserWASQLitePersistence } from "@tanstack/browser-db-sqlite-persistence"
import { Cause, Effect, Exit, Layer, Logger, Metric, References, Schedule, Schema, type Scope, Stream } from "effect"
import { rmSync } from "node:fs"
import { expect, onTestFinished, test } from "vitest"
import { ElectricCollection, ShapeSource } from "../src/index.ts"
import { databaseFile, eventually, storedRows } from "./local.ts"
import { sqlite } from "./sqlite.ts"

// A collection can fail below Electric: the device refuses a read or a write, or a resumed log changes a row the
// collection never had. Electric's own error handler hears none of these.

const Note = Schema.Struct({ id: Schema.String, text: Schema.String })
const change = (operation: string, value: { readonly id: string; readonly text: string }) => ({
  key: value.id,
  value,
  headers: { operation }
})

let cursor = 0
const batch = (offset: string, ...changes: ReadonlyArray<unknown>) =>
  Response.json([...changes, { headers: { control: "up-to-date" } }], {
    headers: {
      "electric-handle": "h",
      "electric-offset": offset,
      // A cursor of its own per answer: Electric's client replays what it remembers for a URL.
      "electric-cursor": String(++cursor),
      "electric-schema": "{}",
      "electric-up-to-date": ""
    }
  })

/** Electric, answering each request with the next batch, and holding it open while there is none. */
const electric = (...answers: Array<Response>) => {
  const asked: Array<string | null> = []
  const source: ShapeSource.Source = {
    request: (url) =>
      Effect.gen(function*() {
        asked.push(new URL(url).searchParams.get("offset"))
        yield* eventually(() => answers.length > 0)
        return answers.shift()!
      })
  }
  return { asked, answer: (next: Response) => void answers.push(next), source }
}

/** The device: a SQLite file whose reads or writes a test can refuse, as a full disk or a lost handle would. */
const device = () => {
  const path = databaseFile()
  onTestFinished(() => rmSync(path, { force: true }))
  const refusing = { reads: false, writes: false }
  const check = (sql: string) => {
    const refused = /^\s*select/i.test(sql)
      ? refusing.reads
      : refusing.writes && /^\s*(insert|update|delete)/i.test(sql)
    if (refused) throw new Error("QuotaExceededError")
  }
  const persistence = Persistence.layer({
    open: () => {
      const database = sqlite(path)
      return {
        ...database,
        execute: async <T>(sql: string, params?: ReadonlyArray<unknown>) => {
          check(sql)
          return database.execute<T>(sql, params)
        },
        executeBatch: async (statements: Parameters<typeof database.executeBatch>[0]) => {
          for (const { sql } of statements) check(sql)
          return database.executeBatch(statements)
        }
      }
    },
    make: (database) => createBrowserWASQLitePersistence({ database })
  })
  return { path, refusing, persistence }
}

const notesOn = (persistence: Layer.Layer<Persistence.Persistence>, source: ShapeSource.Source, table: string) =>
  Effect.gen(function*() {
    const notes = yield* ElectricCollection.make({
      id: `notes:${table}`,
      schema: Note,
      getKey: (row) => row.id,
      shape: { url: "https://electric.test/v1/shape", params: { table } },
      retry: Schedule.spaced("20 millis"),
      persist: { schemaVersion: 1 }
    }).pipe(Effect.provide(yield* Layer.build(persistence)), Effect.provideService(ShapeSource.ShapeSource, source))
    const events: Array<ElectricCollection.SyncEvent> = []
    yield* notes.sync.pipe(
      Stream.runForEach((event) => Effect.sync(() => events.push(event))),
      Effect.forkScoped({ startImmediately: true })
    )
    return { notes, events, stopped: () => events.filter((event) => event._tag === "Stopped") }
  })

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.timeout("10 seconds")))

/** A collection with row `a` stored, whose device refused to store row `b`, with writes allowed again. */
const refusedWrite = Effect.gen(function*() {
  const disk = device()
  const shape = electric(batch("1_0", change("insert", { id: "a", text: "a" })))
  const made = yield* notesOn(disk.persistence, shape.source, crypto.randomUUID())
  yield* made.notes.preload
  yield* made.notes.currentApplied
  const view = yield* LiveQuery.make((q) => q.from({ note: made.notes.tanstack }))
  yield* view.preload
  disk.refusing.writes = true
  shape.answer(batch("2_0", change("insert", { id: "b", text: "b" })))
  yield* eventually(() => made.notes.tanstack.status === "error")
  disk.refusing.writes = false
  return { ...made, ...disk, shape, view }
})

test("a refused device write stops the shape, and reconnect resumes it with its rows and its live queries", async () => {
  const logs: Array<Record<string, unknown>> = []
  const recorder = Logger.make(({ fiber, message }) => {
    if (String(message) === "electric.shape.stopped") logs.push({ ...fiber.getRef(References.CurrentLogAnnotations) })
  })
  await run(
    Effect.gen(function*() {
      const { events, notes, path, shape, stopped, view } = yield* refusedWrite
      yield* eventually(() => stopped().length === 1)
      expect(events.at(-1)).toMatchObject({ _tag: "Stopped", error: { _tag: "SyncFailed" } })
      expect(logs).toEqual([{ collection: "notes", status: "none", error: "PersistedCollectionDurabilityError" }])
      expect(
        yield* Metric.value(Metric.withAttributes(ElectricCollection.stops, { collection: "notes", status: "none" }))
      )
        .toMatchObject({ count: 1 })
      expect(view.tanstack.status).toBe("error")
      const asked = shape.asked.length
      const applied = yield* notes.currentApplied.pipe(Effect.forkScoped({ startImmediately: true }))

      // A second press of Retry joins the first: it must not end the run that is starting.
      yield* Effect.all([notes.reconnect, notes.reconnect], { concurrency: "unbounded" })
      expect([...notes.tanstack.keys()]).toContain("a")
      shape.answer(batch("2_0", change("insert", { id: "b", text: "b" })))
      yield* eventually(() => notes.tanstack.status === "ready")
      yield* eventually(() => applied.pollUnsafe() !== undefined)
      // It asked again from the last batch the device stored, so the refused one arrived again.
      expect(shape.asked.slice(asked, asked + 1)).toEqual(["1_0"])
      expect(storedRows(path, notes.id)).toBe(2)

      // The view recovers too. `cleanup` would have ended it for good, so later changes would never show in it.
      yield* eventually(() => view.tanstack.status === "ready")
      shape.answer(batch("3_0", change("insert", { id: "c", text: "c" }), change("update", { id: "a", text: "a2" })))
      yield* eventually(() => view.tanstack.size === 3)
      expect((yield* view.toArray).map(({ id, text }) => `${id}:${text}`).sort()).toEqual(["a:a2", "b:b", "c:c"])
      expect(stopped()).toHaveLength(1)
      yield* notes.reconnect
      expect(notes.tanstack.status).toBe("ready")
    }).pipe(Effect.provide(Logger.layer([recorder])), Effect.provideService(Metric.MetricRegistry, new Map()))
  )
})

test("a resumed log that changes a row the collection never had stops the shape, and reconnect refetches it", async () => {
  await run(Effect.gen(function*() {
    const disk = device()
    const table = crypto.randomUUID()
    yield* Effect.scoped(Effect.gen(function*() {
      const shape = electric(batch("1_0", change("insert", { id: "a", text: "a" })))
      const { notes } = yield* notesOn(disk.persistence, shape.source, table)
      yield* notes.preload
      yield* notes.currentApplied
      yield* eventually(() => storedRows(disk.path, notes.id) === 1)
    }))
    const shape = electric(batch("2_0", change("update", { id: "hidden", text: "x" })))
    const { notes, stopped } = yield* notesOn(disk.persistence, shape.source, table)
    yield* notes.restored
    yield* eventually(() => stopped().length === 1)
    expect(shape.asked).toEqual(["1_0"])
    shape.answer(batch("2_0", change("insert", { id: "a", text: "a" }), change("insert", { id: "hidden", text: "x" })))
    yield* notes.reconnect
    yield* eventually(() => notes.tanstack.status === "ready")
    // The log can't be resumed past a missing row, so the whole shape is asked for again.
    expect(shape.asked[1]).toBe("-1")
    expect([...notes.tanstack.keys()].sort()).toEqual(["a", "hidden"])
  }))
})

test("a device that can't be read stops the shape, and reconnect restores it once it can", async () => {
  await run(Effect.gen(function*() {
    const disk = device()
    const table = crypto.randomUUID()
    yield* Effect.scoped(Effect.gen(function*() {
      const shape = electric(batch("1_0", change("insert", { id: "a", text: "a" })))
      const { notes } = yield* notesOn(disk.persistence, shape.source, table)
      yield* notes.preload
      yield* eventually(() => storedRows(disk.path, notes.id) === 1)
    }))
    disk.refusing.reads = true
    const shape = electric()
    const { notes, stopped } = yield* notesOn(disk.persistence, shape.source, table)
    expect(Exit.isFailure(yield* Effect.exit(notes.restored))).toBe(true)
    yield* eventually(() => stopped().length === 1)
    // Still unreadable: the retry says so again instead of waiting in silence.
    yield* notes.reconnect
    yield* eventually(() => stopped().length === 2)
    disk.refusing.reads = false
    yield* notes.reconnect
    yield* notes.restored
    expect([...notes.tanstack.keys()]).toEqual(["a"])
    yield* eventually(() => shape.asked.length > 0)
    expect(shape.asked).toEqual(["1_0"])
  }))
})

test("evict removes the rows from memory and the device after an earlier device write was refused", async () => {
  await run(Effect.gen(function*() {
    const { notes, path, shape, view } = yield* refusedWrite
    expect(storedRows(path, notes.id)).toBe(1)
    const asked = shape.asked.length
    yield* Effect.all([notes.evict, notes.evict], { concurrency: "unbounded" })
    expect([...notes.tanstack.keys()]).toEqual([])
    expect(storedRows(path, notes.id)).toBe(0)
    // The reader's rows are gone before any request, and the shape then starts over.
    shape.answer(batch("5_0", change("insert", { id: "z", text: "z" })))
    yield* eventually(() => view.tanstack.status === "ready" && view.tanstack.size === 1)
    expect(shape.asked.slice(asked)).toEqual(["-1", "5_0"])
    expect((yield* view.toArray).map(({ id }) => id)).toEqual(["z"])
  }))
})

test("a reset the device refuses fails evict, says the shape stopped, and a later evict succeeds", async () => {
  await run(Effect.gen(function*() {
    const { notes, path, refusing, stopped } = yield* refusedWrite
    refusing.writes = true
    const failed = yield* Effect.exit(notes.evict)
    expect(Exit.isFailure(failed) && Cause.squash(failed.cause)).toBeInstanceOf(ElectricCollection.SyncFailed)
    yield* eventually(() => stopped().length === 2)
    refusing.writes = false
    yield* notes.evict
    expect([...notes.tanstack.keys()]).toEqual([])
    expect(storedRows(path, notes.id)).toBe(0)
  }))
})

test("a collection read after its scope closed is no stop: nothing is logged or counted", async () => {
  const logs: Array<string> = []
  const recorder = Logger.make(({ message }) => void logs.push(String(message)))
  await run(
    Effect.gen(function*() {
      const shape = electric()
      const closed = yield* Effect.scoped(Effect.gen(function*() {
        const { notes: stored } = yield* notesOn(device().persistence, shape.source, "stored")
        const memory = yield* ElectricCollection.make({
          id: "notes:memory",
          schema: Note,
          getKey: (row) => row.id,
          shape: { url: "https://electric.test/v1/shape", params: { table: "memory" } }
        }).pipe(Effect.provide(Persistence.memory), Effect.provideService(ShapeSource.ShapeSource, shape.source))
        return [stored, memory]
      }))
      // TanStack DB starts a cleaned-up collection again for whoever still reads it, such as a page being left.
      for (const { tanstack } of closed) tanstack.startSyncImmediate()
      yield* Effect.sleep("50 millis")
      expect(logs.filter((message) => message === "electric.shape.stopped")).toEqual([])
      expect(
        yield* Metric.value(Metric.withAttributes(ElectricCollection.stops, { collection: "notes", status: "none" }))
      ).toMatchObject({ count: 0 })
    }).pipe(Effect.provide(Logger.layer([recorder])), Effect.provideService(Metric.MetricRegistry, new Map()))
  )
})
