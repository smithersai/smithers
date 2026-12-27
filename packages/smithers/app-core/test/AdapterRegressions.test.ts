import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import { expect, it, vi } from "vitest"
import { CauseReceipt, Core } from "../src/index.ts"
import { cliClient, evidence, flows, guiClient, projections, run, world } from "./support/fixture.ts"

const node = (blockId: string) => ({
  operation: "plan/upsert-node",
  payload: { page: "demo", blockId, title: blockId }
})
const pane = (paneId: string) => ({ operation: "pane/maximize", payload: { paneId } })

const next = (api: Core.CoreApi, query: Core.Query, after: string, submit?: Core.Intent) =>
  run(
    Effect.gen(function*() {
      const first = yield* Effect.forkChild(Stream.runHead(api.changes(query, after)), { startImmediately: true })
      yield* Effect.yieldNow
      if (submit) yield* api.submit(submit)
      return Option.getOrThrow(yield* Fiber.join(first))
    }).pipe(Effect.timeout("1 second"))
  )

it("returns the same unknown-command refusal with or without payload flags", async () => {
  const { cli } = await cliClient((await world()).engine)
  const bare = await run(cli.run(["nope/missing"]))
  expect(bare.exitCode).toBe(1)
  expect(JSON.parse(bare.stderr)).toMatchObject({ code: "not_found", operation: "nope/missing" })
  for (const args of [["--id", "1"], ["--arg.id", "1"], ["--input-json", "{}"]]) {
    expect(await run(cli.run(["nope/missing", ...args]))).toEqual(bare)
  }
  expect((await run(cli.run(["plan/nodes", "--id", "1"]))).exitCode).toBe(2)
})

it("keeps notifying current and late subscribers after a subscriber throws", async () => {
  const { gui } = await guiClient((await world()).engine)
  const live = await run(gui.queries.live("plan/nodes"))
  const counts: Array<number> = []
  const late: Array<number> = []
  const stops = [
    live.subscribe(() => {
      throw new Error("broken listener")
    }),
    live.subscribe(() => counts.push(live.current().length))
  ]
  try {
    await run(gui.actions.dispatch("plan/upsert-node", node("a").payload))
    await vi.waitFor(() => expect(counts).toEqual([1]))
    stops.push(live.subscribe(() => late.push(live.current().length)))
    await run(gui.actions.dispatch("plan/upsert-node", node("b").payload))
    await vi.waitFor(() => expect(late).toEqual([2]))
    expect(counts).toEqual([1, 2])
    expect(live.current()).toHaveLength(2)
  } finally {
    for (const stop of stops) stop()
  }
})

it("unsubscribes registrations of the same callback independently", async () => {
  const { gui } = await guiClient((await world()).engine)
  const live = await run(gui.queries.live("plan/nodes"))
  const counts: Array<number> = []
  const listener = () => {
    counts.push(live.current().length)
  }
  const stopFirst = live.subscribe(listener)
  const stopSecond = live.subscribe(listener)
  try {
    stopFirst()
    stopFirst()
    await run(gui.actions.dispatch("plan/upsert-node", node("a").payload))
    await vi.waitFor(() => expect(counts).toEqual([1]))
  } finally {
    stopSecond()
  }
})

it("catches up only on changes to the requested collection or key", async () => {
  const api = await run((await world()).engine.open(evidence.strip))
  const all = { query: "plan/nodes" }
  const one = { query: "plan/nodes", params: { key: "demo#a" } }
  const before = await run(api.read(all))
  await run(api.submit(pane("main")))
  expect((await next(api, all, before.cursor, node("a"))).cursor).toBe("2")
  await run(api.submit(node("b")))
  expect((await next(api, one, "2", node("a"))).cursor).toBe("4")
  expect((await next(api, all, "3")).rows).toHaveLength(2)
  expect((await next(api, one, "3")).rows).toHaveLength(1)
})

it("waits for a missing key in the requested collection", async () => {
  const api = await run((await world()).engine.open(evidence.strip))
  await run(api.submit(node("b")))
  const one = { query: "plan/nodes", params: { key: "demo#a" } }
  expect((await next(api, one, "0", node("a"))).rows).toHaveLength(1)
})

it("does not replay an unchanged row after an identical write", async () => {
  const api = await run((await world()).engine.open(evidence.strip))
  await run(api.submit(pane("first")))
  await run(api.submit(pane("first")))
  expect((await next(api, { query: "pane/state" }, "1", pane("second"))).cursor).toBe("3")
})

it("resumes at the largest restored sequence and keeps output references distinct", async () => {
  const { credentials, engine } = await world()
  const original = await run(engine.open(evidence.strip))
  const a = await run(original.submit(node("a")))
  const b = await run(original.submit(node("b")))
  for (const initialJournalSeq of [undefined, 1, 4]) {
    const restored = await run(Core.make({
      credentials,
      flows,
      projections,
      ...(initialJournalSeq === undefined ? {} : { initialJournalSeq }),
      initialRows: [{ collection: "plan", key: "demo#a", row: a.output }],
      initialReceipts: [{ receipt: b.cause }, { receipt: a.cause }]
    }))
    const api = await run(restored.open(evidence.strip))
    const head = Math.max(2, initialJournalSeq ?? 0)
    expect((await run(api.read({ query: "plan/nodes" }))).cursor).toBe(String(head))
    expect((await next(api, { query: "plan/nodes" }, "0")).cursor).toBe(String(head))
    const created = await run(api.submit(pane("main")))
    expect(created.journalSeq).toBe(head + 1)
    for (const request of [a, b, created]) {
      const query = { query: CauseReceipt.query, params: { ref: request.outputRef } }
      expect((await next(api, query, "0")).rows).toEqual([request.cause])
    }
  }
})

it("exposes the documented service and receipt schema", () => {
  expect(Core.SmithersCore).toBeDefined()
  expect(CauseReceipt.CauseReceipt).toBeDefined()
})
