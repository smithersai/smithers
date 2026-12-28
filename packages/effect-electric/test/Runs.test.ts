import { createCollection, type LoadSubsetOptions, type SyncConfig } from "@tanstack/db"
import { expect, test } from "vitest"
import { runs } from "../src/internal/Runs.ts"

type Row = { id: string }
type Sync = SyncConfig<Row, string | number>["sync"]
type Params = Parameters<Sync>[0]

/** A collection over `source`, whose every run and failure is recorded. */
const over = (source: (params: Params, run: number) => ReturnType<Sync>) => {
  const failures: Array<unknown> = []
  const params: Array<Params> = []
  const controlled = runs((cause) => failures.push(cause))
  const sync = controlled.around(((next: Params) => source(next, params.push(next))) as never) as unknown as Sync
  const db = createCollection<Row>({ id: crypto.randomUUID(), getKey: (row) => row.id, sync: { sync } })
  return { controlled, db, failures, params }
}

const insert = (params: Params, id: string) => {
  params.begin()
  params.write({ type: "insert", value: { id } })
  params.commit()
}

test("a failed run is cleaned up before the next starts, and nothing it does later lands", async () => {
  const order: Array<string> = []
  const { controlled, db, failures, params } = over((next, run) => {
    order.push(`start ${run}`)
    if (run === 1) insert(next, "a")
    next.markReady()
    return () => void order.push(`end ${run}`)
  })
  db.startSyncImmediate()
  expect(controlled.recover()).toBeUndefined()
  params[0]!.markError("disk full")
  expect([db.status, failures]).toEqual(["error", ["disk full"]])
  await controlled.recover()
  expect(order).toEqual(["start 1", "end 1", "start 2"])
  expect(db.status).toBe("ready")
  params[0]!.markError("late")
  insert(params[0]!, "late")
  insert(params[1]!, "b")
  expect([...db.keys()]).toEqual(["a", "b"])
  expect([db.status, failures]).toEqual(["ready", ["disk full"]])
})

test("callers during a restart join it, even when the ending run fails again or rejects its cleanup", async () => {
  let end!: (failure: Error) => void
  const { controlled, db, failures, params } = over((next, run) => {
    if (run === 2) next.markReady()
    return () => new Promise<void>((_, reject) => (end = reject))
  })
  db.startSyncImmediate()
  params[0]!.markError("first")
  const restarting = controlled.recover()
  expect(controlled.recover()).toBe(restarting)
  await Promise.resolve()
  params[0]!.markError("second")
  expect(controlled.recover()).toBe(restarting)
  end(new Error("cleanup"))
  await restarting
  expect(params).toHaveLength(2)
  expect(db.status).toBe("ready")
  // The failure of the run that ended is not the new one's.
  expect(controlled.recover()).toBeUndefined()
  expect(failures).toEqual(["first", "second"])
})

test("closing the collection during a restart waits for it and starts nothing", async () => {
  let end!: () => void
  const { controlled, db, params } = over(() => () => new Promise<void>((resolve) => (end = resolve)))
  db.startSyncImmediate()
  params[0]!.markError("failed")
  const restarting = controlled.recover()
  await Promise.resolve()
  const closed = db.cleanup()
  params[0]!.markError("after closing")
  end()
  await Promise.all([restarting, closed])
  expect(params).toHaveLength(1)
  expect(db.status).toBe("cleaned-up")
  expect(controlled.recover()).toBeUndefined()
})

test("a run that throws as it starts is a failure, and only a restarted one can be tried again", async () => {
  const boom = new Error("boom")
  const first = over(() => {
    throw boom
  })
  expect(() => first.db.startSyncImmediate()).toThrow(boom)
  expect([first.db.status, first.failures]).toEqual(["error", [boom]])
  expect(first.controlled.recover()).toBeUndefined()

  const later = over((next, run) => {
    if (run === 2) throw boom
    if (run === 3) next.markReady()
  })
  later.db.startSyncImmediate()
  later.params[0]!.markError("failed")
  await later.controlled.recover()
  expect([later.db.status, later.failures]).toEqual(["error", ["failed", boom]])
  await later.controlled.recover()
  expect(later.db.status).toBe("ready")
})

test("a watcher hears the next failure, or at once the one that already happened", () => {
  const { controlled, db, params } = over(() => undefined)
  db.startSyncImmediate()
  let heard = 0
  const off = controlled.watch(() => heard++)
  expect(heard).toBe(0)
  params[0]!.markError("failed")
  expect(heard).toBe(1)
  off()
  params[0]!.markError("again")
  expect(heard).toBe(1)
  controlled.watch(() => heard++)
  expect(heard).toBe(2)
})

test("subset demands reach the run that is current", async () => {
  const demands: Array<string> = []
  const result = (name: string) => ({
    loadSubset: () => {
      demands.push(`load ${name}`)
      return true as const
    },
    unloadSubset: () => void demands.push(`unload ${name}`)
  })
  const starts: Array<Params> = []
  const controlled = runs(() => undefined)
  const whole = controlled.around(
    ((params: Params) => {
      if (starts.push(params) === 3) throw new Error("no run")
      return result(String(starts.length))
    }) as never
  ) as unknown as Sync
  const db = createCollection<Row>({
    id: crypto.randomUUID(),
    getKey: (row) => row.id,
    sync: { sync: () => undefined }
  })
  const demand: LoadSubsetOptions = {}
  const held = whole({ ...paramsOf(db), markError: () => undefined }) as Exclude<ReturnType<Sync>, void | (() => void)>
  for (let run = 1; run <= 3; run++) {
    expect(held.loadSubset!(demand)).toBe(true)
    held.unloadSubset!(demand)
    starts[run - 1]!.markError()
    await controlled.recover()
  }
  // The third start threw, so no run holds a demand.
  expect(demands).toEqual(["load 1", "unload 1", "load 2", "unload 2"])
})

/** The controls TanStack DB gives a sync, of a collection that syncs nothing. */
const paramsOf = (db: { readonly startSyncImmediate: () => void; config: { sync: { sync: unknown } } }): Params => {
  let params!: Params
  db.config.sync.sync = (next: Params) => void (params = next)
  db.startSyncImmediate()
  return params
}
