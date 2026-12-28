import { snakeCamelMapper } from "@electric-sql/client"
import { Duration, Effect, Option, Schema, Stream } from "effect"
import { expect, test } from "vitest"
import { ElectricCollection, ShapeSource } from "../src/index.ts"

const Note = Schema.Struct({
  id: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  nickName: Schema.optionalKey(Schema.String)
})

const make = (operation: string, value: Record<string, unknown>, camel = true, schema: typeof Note = Note) => {
  const asked: Array<string | null> = []
  return Effect.map(
    ElectricCollection.make({
      id: `people:${crypto.randomUUID()}`,
      schema,
      getKey: (row) => row.id,
      shape: {
        url: "https://electric.test/v1/shape",
        params: { table: crypto.randomUUID() },
        ...(camel ? { columnMapper: snakeCamelMapper() } : {})
      }
    }).pipe(Effect.provideService(ShapeSource.ShapeSource, {
      request: (url) =>
        Effect.suspend(() => {
          asked.push(new URL(url).searchParams.get("offset"))
          return new URL(url).searchParams.has("live") ? Effect.never : Effect.succeed(Response.json([
            { key: "a", value, headers: { operation } },
            { headers: { control: "up-to-date" } }
          ], {
            headers: {
              "electric-handle": "h",
              "electric-offset": "1_0",
              "electric-schema": "{}",
              "electric-up-to-date": ""
            }
          }))
        })
    })),
    (people) => ({ asked, people })
  )
}
const run = <A, E>(effect: Effect.Effect<A, E, import("effect").Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.timeout("5 seconds")))

test("an insert without a required column stops the shape before its offset is taken, and names only the column", async () => {
  await run(Effect.gen(function*() {
    const { asked, people } = yield* make("insert", { id: "a", nick_name: "private" })
    people.tanstack.startSyncImmediate()
    const stopped = people.sync.pipe(Stream.filter((event) => event._tag === "Stopped"), Stream.runHead)
    const event = Option.getOrThrow(yield* stopped)
    expect(event).toMatchObject({ error: { cause: { _tag: "IncompleteRow", columns: ["displayName"] } } })
    expect(JSON.stringify(event)).not.toContain("private")
    expect(people.tanstack.size).toBe(0)
    yield* people.reconnect
    yield* Effect.promise(() => expect.poll(() => asked).toEqual(["-1", "-1"]))
  }))
})

test.each([
  {
    row: "an insert with every required column",
    operation: "insert",
    value: { id: "a", display_name: null },
    camel: true
  },
  { row: "one whose columns need no mapper", operation: "insert", value: { id: "a", displayName: "A" }, camel: false }
])("$row is stored", async ({ camel, operation, value }) => {
  await run(Effect.gen(function*() {
    const { people } = yield* make(operation, value, camel)
    yield* people.preload
    expect([...people.tanstack.keys()]).toEqual(["a"])
  }))
})

test("an update may leave out a required column", async () => {
  await run(Effect.gen(function*() {
    const { people } = yield* make("update", { id: "a" })
    yield* people.preload
    expect(people.tanstack.status).toBe("ready")
  }))
})

test("a check on the whole row holds an optimistic write, not a row from Electric", async () => {
  const schema = Note.check(Schema.makeFilter((row) => row.displayName !== row.nickName || "the same name twice"))
  await run(Effect.gen(function*() {
    const { people } = yield* make("insert", { id: "a", display_name: "A", nick_name: "A" }, true, schema)
    yield* people.preload
    expect([...people.tanstack.keys()]).toEqual(["a"])
    const refused = yield* Effect.flip(people.insert({ id: "b", displayName: "B", nickName: "B" }))
    expect(refused).toMatchObject({ _tag: "MutationRefused", operation: "insert" })
  }))
})

test.each([Duration.infinity, "30 days"] as const)("a wait of %s does not time out at once", async (timeout) => {
  await run(Effect.gen(function*() {
    const { people } = yield* make("insert", { id: "a", display_name: null })
    yield* people.preload
    for (const wait of [people.awaitTxId(999, timeout), people.awaitMatch(() => false, timeout)]) {
      expect(Option.isNone(yield* Effect.timeoutOption(wait, "100 millis"))).toBe(true)
    }
  }))
})
