import { Effect } from "effect"
import { FetchHttpClient, HttpEffect } from "effect/http"
import { describe, expect, test } from "vitest"
import { ShapeProxy } from "../src/index.ts"
import { ELECTRIC_URL, electricUp, postgres, scratchTable } from "./fixtures.ts"

type Guard = NonNullable<ShapeProxy.Options["rowAccess"]>
const guard = (allows: Guard["allows"]): Guard => ({ keyColumns: ["id"], allows })

const mount = (options: ShapeProxy.Options, upstream: typeof fetch = globalThis.fetch) =>
  HttpEffect.toWebHandler(
    ShapeProxy.make(options).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, upstream)
    )
  )

test.each([
  { mode: "guarded", rowAccess: guard(() => true), replica: "full" },
  { mode: "unguarded", rowAccess: undefined, replica: null }
])(
  "a $mode shape asks Electric for replica=$replica, whatever the browser asks for",
  async ({ replica, rowAccess }) => {
    const asked: Array<string | null> = []
    const handler = mount({ url: "http://electric.test", shape: { table: "notes" }, rowAccess }, async (input) => {
      asked.push(new URL(String(input)).searchParams.get("replica"))
      return Response.json([])
    })
    await handler(new Request("http://app.test/shape?offset=-1&replica=default"))
    expect(asked).toEqual([replica])
  }
)

describe.skipIf(!electricUp)("an update of a column the guard doesn't read, through Electric", () => {
  test.each([
    { row: "denied", guard: guard((row) => row["n"] !== "1"), body: "withheld" },
    { row: "allowed", guard: guard((row) => row["n"] === "1"), body: "delivered" }
  ])("of a row that is $row is $body", async ({ body, guard }) => {
    const changes = await Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        const { rename, table, write } = yield* scratchTable
        yield* write({ id: "a", text: "first", n: 1 })
        const handler = mount({ url: ELECTRIC_URL, shape: { table }, rowAccess: guard })
        const ask = (query: Record<string, string>) =>
          Effect.promise(() => handler(new Request(`http://app.test/shape?${new URLSearchParams(query)}`)))
        // Read to the end of the first log, then follow the update live.
        let offset = "-1"
        let handle = ""
        const next = (live: boolean) =>
          Effect.gen(function*() {
            const response = yield* ask({
              offset,
              ...(handle === "" ? {} : { handle }),
              ...(live ? { live: "true" } : {})
            })
            expect(response.status).toBe(200)
            offset = response.headers.get("electric-offset")!
            handle = response.headers.get("electric-handle")!
            return (yield* Effect.promise(() => response.json())) as ReadonlyArray<{
              readonly value?: Record<string, unknown>
              readonly headers: { readonly operation?: string; readonly control?: string }
            }>
          })
        while (!(yield* next(false)).some(({ headers }) => headers.control === "up-to-date"));
        const before = offset
        yield* rename("a", "second")
        const seen = yield* next(true)
        // Either way the cursor moved past the update, so a withheld one was judged, not missed.
        expect(offset).not.toBe(before)
        return seen.flatMap(({ headers, value }) => value === undefined ? [] : { operation: headers.operation, value })
      })).pipe(Effect.provide(postgres), Effect.timeout("20 seconds"))
    )
    expect(changes).toEqual(
      body === "delivered" ? [{ operation: "update", value: { id: "a", text: "second", n: "1" } }] : []
    )
  })
})

test.skipIf(!electricUp)(
  "a device that followed the shape without whole-row updates is told to fetch it again",
  async () => {
    const answered = await Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        const { table, write } = yield* scratchTable
        yield* write({ id: "a", text: "first", n: 1 })
        const ask = (rowAccess: Guard | undefined, query: string) =>
          Effect.promise(() =>
            mount({ url: ELECTRIC_URL, shape: { table }, rowAccess })(new Request(`http://app.test/shape?${query}`))
          )
        const { headers } = yield* ask(undefined, "offset=-1")
        const handle = headers.get("electric-handle")!
        const response = yield* ask(guard(() => true), `offset=${headers.get("electric-offset")}&handle=${handle}`)
        return {
          status: response.status,
          moved: response.headers.get("electric-handle") !== handle,
          body: yield* Effect.promise(() => response.json())
        }
      })).pipe(Effect.provide(postgres), Effect.timeout("20 seconds"))
    )
    expect(answered).toEqual({ status: 409, moved: true, body: [{ headers: { control: "must-refetch" } }] })
  }
)
