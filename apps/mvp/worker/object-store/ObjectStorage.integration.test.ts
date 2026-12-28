import { Deferred, Effect, Fiber, Layer, Option } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { beforeEach, describe, expect, test } from "vitest"
import type { ObjectStorageLimits } from "../../src/features/trust/contract.ts"
import { type Actor, type Role, Sessions } from "../Actor.vibe"
import { RoleRefused, type Refusal } from "../github/RepoRoles.vibe"
import { testFile } from "../test/harness.ts"
import { canReadCloudObject, classifyExecutionTrust } from "../trust/ExecutionTrust.vibe"
import { getObject, listObjects, makeRoutes, ObjectStoreError, putObject, type R2ByteBacking } from "./CloudObjectStore.vibe"

// What the shared object store keeps, for whom and how much of it, over real Postgres. R2 is a map, so a test can see
// every key it holds; GitHub's answers, a role or a refusal, are scripted.

const runtime = testFile("object_storage")
const MAINT = { id: "11111111-1111-4111-8111-111111111111", login: "maint" }
const ALICE = { id: "33333333-3333-4333-8333-333333333333", login: "alice" }
const BOB = { id: "44444444-4444-4444-8444-444444444444", login: "bob" }
type Person = typeof MAINT
const POLICY = { admins: new Set<string>() }
const personOf = (person: Person, role: Role | null = null): Actor => ({ subject: { kind: "person", id: person.id }, role, login: person.login })

const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) => runtime.runPromise(effect as Effect.Effect<A, E, never>)
const query = <A extends object>(statement: (sql: SqlClient.SqlClient) => Effect.Effect<ReadonlyArray<A>, unknown>) =>
  run(Effect.flatMap(SqlClient.SqlClient, statement))

const memoryR2 = () => {
  const held = new Map<string, Uint8Array>()
  const backing: R2ByteBacking = {
    put: (key, bytes) => Effect.sync(() => void held.set(key, new Uint8Array(bytes))),
    get: (key) => Effect.sync(() => Option.fromUndefinedOr(held.get(key))),
    delete: (key) => Effect.sync(() => void held.delete(key)),
  }
  return { held, backing }
}

beforeEach(() => run(Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  for (const [index, person] of [MAINT, ALICE, BOB].entries()) {
    yield* sql`INSERT INTO people (id, github_id, github_login) VALUES (${person.id}, ${4000 + index}, ${person.login}) ON CONFLICT (id) DO NOTHING`
  }
  yield* sql`TRUNCATE cloud_objects`
})))

const send = (
  method: "GET" | "PUT",
  path: string,
  options: {
    readonly as?: Person
    readonly role?: Role | null | Refusal
    readonly isPublic?: boolean
    readonly body?: Uint8Array<ArrayBuffer>
    readonly r2?: R2ByteBacking
  } = {},
) => run(Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const role = options.role ?? null
  const answered = role === null || role === "guest" || role === "member" || role === "maintainer" || role === "admin"
  const routes = makeRoutes({
    database: Layer.succeed(SqlClient.SqlClient, sql),
    roles: { resolve: () => answered ? Effect.succeed({ role, held: Option.none() }) : Effect.fail(new RoleRefused({ code: role })) } as never,
    policy: POLICY,
    isPublicRepo: () => Effect.succeed(options.isPublic ?? true),
    r2: options.r2,
  })
  const request = new Request(`https://smithers.sh/api/repos/acme/tool/objects${path}`, { method, body: options.body ?? null })
  const response = yield* (routes.fetch as Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, HttpServerRequest.HttpServerRequest | Sessions>).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
    Effect.provideService(Sessions, Sessions.of({
      resolve: Effect.succeed(options.as === undefined ? Option.none() : Option.some(personOf(options.as))),
    })),
  )
  const web = HttpServerResponse.toWeb(response)
  const text = yield* Effect.promise(() => web.text())
  return { status: web.status, retryAfter: web.headers.get("retry-after"), body: (text.startsWith("{") ? JSON.parse(text) : text) as Record<string, any> }
}))

const bytes = (size: number, fill = 1) => new Uint8Array(size).fill(fill)

describe("who may store an object", () => {
  test.each(["app_not_installed", "not_found", "not_configured", null] as const)(
    "a signed-in person with no role on a public repository (%s) stores nothing", async (role) => {
      const { held, backing } = memoryR2()
      expect(await send("PUT", "/wiki/page.md", { as: ALICE, role, body: bytes(8), r2: backing })).toMatchObject({ status: 403, body: { error: "forbidden" } })
      expect(await send("PUT", "/wiki/page.md", { as: ALICE, role, isPublic: false, body: bytes(8), r2: backing })).toMatchObject({ status: 404 })
      expect(held.size).toBe(0)
      expect(await query((sql) => sql`SELECT id FROM cloud_objects`)).toEqual([])
    })

  test("a guest stores a proposal", async () => {
    expect(await send("PUT", "/wiki/page.md", { as: ALICE, role: "guest", body: bytes(8) })).toMatchObject({ status: 201, body: { key: "proposed/alice/page.md" } })
  })

  test.each([["github_unavailable", 503, "unavailable"], ["unavailable", 503, "unavailable"], ["rate_limited", 429, "rate_limited"]] as const)(
    "when the role can't be read (%s), a maintainer's write is refused for now, not filed as a stranger's", async (role, status, error) => {
      expect(await send("PUT", "/audit-report/latest.json", { as: MAINT, role, body: bytes(8) })).toEqual({ status, retryAfter: "5", body: { error } })
      expect(await query((sql) => sql`SELECT object_key FROM cloud_objects`)).toEqual([])
    })

  test("when the role can't be read, a read answers what everyone may see, and never that the rest is missing", async () => {
    await send("PUT", "/wiki/home.md", { as: MAINT, role: "maintainer", body: bytes(8) })
    await send("PUT", "/artifact/build.txt", { as: MAINT, role: "maintainer", body: bytes(8) })
    const outage = { as: MAINT, role: "unavailable" } as const
    expect(await send("GET", "/wiki/home.md", outage)).toMatchObject({ status: 200 })
    expect(await send("GET", "/artifact/build.txt", outage)).toMatchObject({ status: 503 })
    expect(await send("GET", "", { ...outage, isPublic: false })).toMatchObject({ status: 503 })
    expect((await send("GET", "", outage)).body["objects"].map((object: { key: string }) => object.key)).toEqual(["home.md"])
    expect(await send("GET", "/artifact/build.txt", { as: ALICE, role: "guest" })).toMatchObject({ status: 404 })
  })
})

describe("what storage keeps", () => {
  const put = (person: Person, key: string, content: Uint8Array, options: {
    readonly role?: Role; readonly limits?: ObjectStorageLimits; readonly r2?: R2ByteBacking; readonly name?: string
  } = {}) => {
    const role = options.role ?? "guest"
    return Effect.result(putObject({
      owner: "acme", name: options.name ?? "tool", isPublicRepo: true, namespace: "artifact", key, bytes: content, contentType: "text/plain",
      trust: classifyExecutionTrust({ role }), actor: personOf(person, role), policy: POLICY, limits: options.limits,
    }, options.r2))
  }
  const LIMITS: ObjectStorageLimits = { personBytes: 100, personObjects: 3, communityBytes: 150, repositoryBytes: 400 }
  const outcomeOf = (result: { readonly _tag: string; readonly failure?: { readonly code: string } }) => result._tag === "Success" ? "stored" : result.failure!.code

  test("overwriting an object leaves one copy of its bytes, the newest", async () => {
    const { held, backing } = memoryR2()
    for (const fill of [1, 2, 2, 3]) expect(outcomeOf(await run(put(ALICE, "x", bytes(300_000, fill), { r2: backing })))).toBe("stored")
    expect([...held.values()].map((value) => value[0])).toEqual([3])
    const [row] = await query<{ r2_key: string }>((sql) => sql`SELECT r2_key FROM cloud_objects`)
    expect([...held.keys()]).toEqual([row!.r2_key])
  })

  test("a refused overwrite stores no bytes and keeps the first object", async () => {
    const { held, backing } = memoryR2()
    await run(put(MAINT, "untrusted/alice/x", bytes(8, 1), { role: "maintainer", r2: backing }))
    const before = [...held.keys()]
    expect(outcomeOf(await run(put(ALICE, "x", bytes(8, 2), { r2: backing })))).toBe("ops_repo_forbidden")
    expect([...held.keys()]).toEqual(before)
  })

  test("whoever takes over a released login can't overwrite what its last owner stored", async () => {
    await run(put(ALICE, "x", bytes(8, 1)))
    expect(outcomeOf(await run(put({ ...BOB, login: "alice" }, "x", bytes(8, 2))))).toBe("ops_repo_forbidden")
  })

  test("a contributor's bytes count over every repository, replacements once, and a refusal stores nothing", async () => {
    const { held, backing } = memoryR2()
    const limited = { limits: LIMITS, r2: backing }
    expect(outcomeOf(await run(put(ALICE, "a", bytes(60), limited)))).toBe("stored")
    expect(outcomeOf(await run(put(ALICE, "a", bytes(90), limited)))).toBe("stored")
    const kept = [...held.keys()]
    expect(outcomeOf(await run(put(ALICE, "b", bytes(11), { ...limited, name: "other" })))).toBe("quota_exceeded")
    expect(outcomeOf(await run(put(ALICE, "a", bytes(101), limited)))).toBe("quota_exceeded")
    expect([...held.keys()]).toEqual(kept)
    expect(await query((sql) => sql`SELECT bytes::int AS bytes FROM cloud_objects`)).toEqual([{ bytes: 90 }])
    expect(outcomeOf(await run(put(ALICE, "b", bytes(10), { ...limited, name: "other" })))).toBe("stored")
  })

  test("a contributor's objects are counted too, so empty ones aren't free", async () => {
    const outcomes = []
    for (const key of ["a", "b", "c", "d"]) outcomes.push(outcomeOf(await run(put(ALICE, key, bytes(0), { limits: LIMITS }))))
    expect(outcomes).toEqual(["stored", "stored", "stored", "quota_exceeded"])
  })

  test("contributors fill only their share: a maintainer still writes, up to the repository's own limit", async () => {
    expect(outcomeOf(await run(put(ALICE, "a", bytes(90), { limits: LIMITS })))).toBe("stored")
    expect(outcomeOf(await run(put(BOB, "a", bytes(61), { limits: LIMITS })))).toBe("quota_exceeded")
    expect(outcomeOf(await run(put(MAINT, "a", bytes(310), { role: "maintainer", limits: LIMITS })))).toBe("stored")
    expect(outcomeOf(await run(put(MAINT, "b", bytes(1), { role: "maintainer", limits: LIMITS })))).toBe("quota_exceeded")
  })

  test("concurrent writes by one contributor can't pass their limit together", async () => {
    const results = await run(Effect.all(
      Array.from({ length: 4 }, (_, index) => put(ALICE, `k${index}`, bytes(60), { limits: LIMITS })),
      { concurrency: "unbounded" },
    ))
    expect(results.map(outcomeOf).sort()).toEqual(["quota_exceeded", "quota_exceeded", "quota_exceeded", "stored"])
  })

  test("the route answers 413 once the store is full", async () => {
    await query((sql) => sql`
      INSERT INTO cloud_objects (repo_id, namespace, object_key, r2_key, sha256, content_type, bytes, execution_trust, created_by_person_id)
      VALUES ('github/acme/other', 'artifact', 'big', 'k', ${"a".repeat(64)}, 'text/plain', ${128 * 1024 * 1024}, 'untrusted_contributor', ${ALICE.id}::uuid) RETURNING id`)
    expect(await send("PUT", "/artifact/x", { as: ALICE, role: "guest", body: bytes(1) })).toMatchObject({ status: 413, body: { error: "quota_exceeded" } })
  })

  test("a write whose bytes R2 refuses leaves the last object readable", async () => {
    const { backing } = memoryR2()
    await run(put(ALICE, "x", bytes(8, 1), { r2: backing }))
    const down: R2ByteBacking = { ...backing, put: () => Effect.fail(new ObjectStoreError({ code: "unavailable", message: "down" })) }
    expect(outcomeOf(await run(put(ALICE, "x", bytes(8, 2), { r2: down })))).toBe("unavailable")
    const read = await run(getObject({ owner: "acme", name: "tool", isPublicRepo: true, namespace: "artifact", key: "untrusted/alice/x", actor: personOf(MAINT), role: "member", policy: POLICY }, backing))
    expect(read.bytes).toEqual(bytes(8, 1))
  })

  test("a write whose old bytes R2 won't delete still succeeds", async () => {
    const { backing } = memoryR2()
    const stuck: R2ByteBacking = { ...backing, delete: () => Effect.fail(new ObjectStoreError({ code: "unavailable", message: "stuck" })) }
    expect(outcomeOf(await run(put(ALICE, "x", bytes(8, 1), { r2: stuck })))).toBe("stored")
    expect(outcomeOf(await run(put(ALICE, "x", bytes(8, 2), { r2: stuck })))).toBe("stored")
  })

  test("a read that a replacement overtakes answers the new bytes, not a missing object", async () => {
    const { backing } = memoryR2()
    await run(put(MAINT, "x", bytes(300_000, 1), { role: "maintainer", r2: backing }))
    const read = await run(Effect.gen(function* () {
      const reading = yield* Deferred.make<void>()
      const replaced = yield* Deferred.make<void>()
      let first = true
      const slow: R2ByteBacking = {
        ...backing,
        get: (key) => Effect.suspend(() => {
          if (!first) return backing.get(key)
          first = false
          return Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(replaced)), Effect.andThen(backing.get(key)))
        }),
      }
      const fiber = yield* Effect.forkChild(getObject({ owner: "acme", name: "tool", isPublicRepo: true, namespace: "artifact", key: "x", actor: personOf(MAINT), role: "maintainer", policy: POLICY }, slow))
      yield* Deferred.await(reading)
      yield* put(MAINT, "x", bytes(300_000, 2), { role: "maintainer", r2: backing })
      yield* Deferred.succeed(replaced, undefined)
      return yield* Fiber.join(fiber)
    }))
    expect(read.bytes[0]).toBe(2)
  })
})

describe("a list holds what its reader may see", () => {
  const VISIBILITIES = ["public", "repo_members", "owner_only"] as const
  const seed = (key: string, visibility: (typeof VISIBILITIES)[number], by: Person | null, minutesAgo = 0) => query((sql) => sql`
    INSERT INTO cloud_objects (repo_id, namespace, object_key, r2_key, sha256, content_type, bytes, visibility, execution_trust, created_by_person_id, updated_at)
    VALUES ('github/acme/tool', 'artifact', ${key}, ${key}, ${"a".repeat(64)}, 'text/plain', 1, ${visibility}, 'trusted_maintainer', ${by?.id ?? null}::uuid, now() - make_interval(mins => ${minutesAgo})) RETURNING id`)

  test("objects the reader can't see don't use up the limit", async () => {
    await seed("readable", "public", MAINT, 10)
    for (let index = 0; index < 5; index++) await seed(`hidden-${index}`, "repo_members", BOB)
    const listed = await run(listObjects({ owner: "acme", name: "tool", isPublicRepo: true, limit: 1, actor: personOf(ALICE), role: "guest", policy: POLICY }))
    expect(listed.map((object) => object.key)).toEqual(["readable"])
  })

  test("a list agrees with a single read for every visibility, author, reader and role", async () => {
    const objects = VISIBILITIES.flatMap((visibility) => [ALICE, null].map((by) => ({ key: `${visibility}-${by?.login ?? "nobody"}`, visibility, by })))
    for (const object of objects) await seed(object.key, object.visibility, object.by)
    const agent: Actor = { ...personOf(ALICE), act: { kind: "agent", id: "mcp:1" } }
    const readers: ReadonlyArray<Actor | undefined> = [undefined, personOf(ALICE), agent, personOf(BOB)]
    for (const isPublicRepo of [true, false]) for (const actor of readers) for (const role of [null, "guest", "member", "maintainer", "admin"] as const) {
      const listed = await run(listObjects({ owner: "acme", name: "tool", isPublicRepo, actor, role, policy: POLICY }))
      const allowed = objects.filter((object) => canReadCloudObject({
        repoFullName: "acme/tool", isPublicRepo, visibility: object.visibility, createdByPersonId: object.by?.id ?? null, actor, role, policy: POLICY,
      }))
      expect(listed.map((object) => object.key).sort(), JSON.stringify({ isPublicRepo, actor, role })).toEqual(allowed.map((object) => object.key).sort())
    }
  })
})
