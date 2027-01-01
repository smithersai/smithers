import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { expect, expectTypeOf, it } from "vitest"
import { type RegistryArgs, registryLayer } from "../src/internal/RegistryArgs.ts"

class Host extends Context.Service<Host, string>()("test/RegistryArgs/Host") {}
class Catalog extends Context.Service<Catalog, string>()("test/RegistryArgs/Catalog") {}
type Unavailable = { readonly reason: "unavailable" }

// All eight layer signatures, both ways to omit a registry, and an extra argument.
type Calls = {
  omitted: []
  explicit: [undefined]
  extra: [Layer.Layer<Catalog>, undefined]
  empty: [Layer.Layer<never>]
  catalog: [Layer.Layer<Catalog>]
  check: [Layer.Layer<never, Unavailable>]
  load: [Layer.Layer<Catalog, Unavailable>]
  setup: [Layer.Layer<never, never, Host>]
  read: [Layer.Layer<Catalog, never, Host>]
  connect: [Layer.Layer<never, Unavailable, Host>]
  discover: [Layer.Layer<Catalog, Unavailable, Host>]
}

type Accepted<A, E, R> = {
  [K in keyof Calls]: Calls[K] extends RegistryArgs<A, E, R> ? K : never
}[keyof Calls]

// A layer can provide extra services, require fewer inputs or fail in fewer
// ways. Omission is legal only when all three declared types are never.
type Pure = "empty" | "catalog"
type Fallible = "check" | "load"
type Hosted = "setup" | "read"
expectTypeOf<Accepted<never, never, never>>().toEqualTypeOf<Pure | "omitted" | "explicit">()
expectTypeOf<Accepted<Catalog, never, never>>().toEqualTypeOf<"catalog">()
expectTypeOf<Accepted<never, Unavailable, never>>().toEqualTypeOf<Pure | Fallible>()
expectTypeOf<Accepted<Catalog, Unavailable, never>>().toEqualTypeOf<"catalog" | "load">()
expectTypeOf<Accepted<never, never, Host>>().toEqualTypeOf<Pure | Hosted>()
expectTypeOf<Accepted<Catalog, never, Host>>().toEqualTypeOf<"catalog" | "read">()
expectTypeOf<Accepted<never, Unavailable, Host>>().toEqualTypeOf<Pure | Fallible | Hosted | "connect" | "discover">()
expectTypeOf<Accepted<Catalog, Unavailable, Host>>().toEqualTypeOf<"catalog" | "load" | "read" | "discover">()

const choices = ["omitted", "explicit", "empty", "setup", "first", "second"] as const
const pairs = choices.flatMap((left) => choices.map((right) => [left, right] as const))

it.each(pairs)("preserves services and scoped sharing for %s then %s", async (left, right) => {
  const acquired: Array<string> = []
  const released: Array<string> = []
  const open = (name: string) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        acquired.push(name)
        return name
      }),
      () => Effect.sync(() => released.push(name))
    )
  const setup = Layer.effectDiscard(open("setup"))
  const first = Layer.effect(Catalog, open("first"))
  const second = Layer.effect(Catalog, open("second"))
  const select = {
    omitted: () => registryLayer<never, never, never>([]),
    explicit: () => registryLayer<never, never, never>([undefined]),
    empty: () => registryLayer([Layer.empty]),
    setup: () => registryLayer([setup]),
    first: () => registryLayer([first]),
    second: () => registryLayer([second])
  }

  // Only the two catalogs publish a service. Setup must still run once,
  // even though its output, error and requirement types are all never.
  const pair = [left, right]
  const expected = pair.map((name) => name === "first" || name === "second" ? Option.some(name) : Option.none())
  const resources = [...new Set(pair.filter((name) => name === "setup" || name === "first" || name === "second"))]
  const actual = await Effect.gen(function*() {
    const memo = yield* Layer.makeMemoMap
    const scope = yield* Effect.scope
    const values = yield* Effect.forEach(pair, (choice) => Layer.buildWithMemoMap(select[choice](), memo, scope))
    expect(released).toEqual([])
    return values.map((context) => Context.getOption(context, Catalog))
  }).pipe(Effect.scoped, Effect.runPromise)
  expect(actual).toEqual(expected)
  expect(acquired).toEqual(resources)
  expect(released.toSorted()).toEqual(resources.toSorted())
})

it("blocks registration on a typed registry failure and builds again under a different host", async () => {
  const unavailable: Unavailable = { reason: "unavailable" }
  const events: Array<string> = []
  const load = Effect.gen(function*() {
    const host = yield* Host
    yield* Effect.acquireRelease(
      Effect.sync(() => events.push(`open ${host}`)),
      () => Effect.sync(() => events.push(`close ${host}`))
    )
    if (host === "offline") return yield* Effect.fail(unavailable)
    return host
  })
  const registry = registryLayer([Layer.effect(Catalog, load)])
  expectTypeOf(registry).toEqualTypeOf<Layer.Layer<Catalog, Unavailable, Host>>()
  const registration = Layer.effectDiscard(Effect.map(Catalog, (catalog) => events.push(`register ${catalog}`)))
  const build = (host: string) =>
    Layer.build(registration.pipe(Layer.provideMerge(registry))).pipe(
      Effect.provideService(Host, host),
      Effect.scoped
    )
  expect(await Effect.runPromise(Effect.flip(build("offline")))).toBe(unavailable)
  expect(events).toEqual(["open offline", "close offline"])
  const context = await Effect.runPromise(build("online"))
  expect(Context.get(context, Catalog)).toBe("online")
  expect(events).toEqual(["open offline", "close offline", "open online", "register online", "close online"])
})
