import { digestSync } from "@smthrs/crypto"
import { Deferred, Effect, Fiber, Layer, Option } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { beforeEach, describe, expect, test } from "vitest"
import { type Role, Sessions } from "../Actor.vibe"
import { ObjectStoreError, type R2ByteBacking } from "../object-store/CloudObjectStore.vibe"
import { testFile } from "../test/harness.ts"
import { makeMcpAuthService } from "./Auth.vibe"
import { callCloudFactoryTool, type CloudFactoryToolName } from "./CloudFactoryTools.vibe"
import { McpToolError } from "./Contract.vibe"
import { makeRoutes, mintOneTimeToken, redeemOneTimeToken } from "./OneTimeAuth.vibe"

// What an agent's token may do, from its bearer header to the row it writes: real tokens, authentication, tools and
// Postgres. Only GitHub's answers are scripted: each person's live role on the repository, and that it is public.

const runtime = testFile("mcp_authority")
const MAINT = { id: "11111111-1111-4111-8111-111111111111", login: "maint" }
const ALICE = { id: "33333333-3333-4333-8333-333333333333", login: "alice" }
const BOB = { id: "44444444-4444-4444-8444-444444444444", login: "bob" }
type Person = typeof MAINT
const CLIENT = `smc_${"a".repeat(32)}`
const ORIGIN = "https://smithers.sh"
const REPO = { owner: "acme", name: "tool" }

let roles: Record<string, Role | null>
let issued = 0

const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) => runtime.runPromise(effect as Effect.Effect<A, E, never>)
const query = <A extends object>(statement: (sql: SqlClient.SqlClient) => Effect.Effect<ReadonlyArray<A>, unknown>) =>
  run(Effect.flatMap(SqlClient.SqlClient, statement))

beforeEach(async () => {
  roles = { [MAINT.id]: "maintainer", [ALICE.id]: "guest", [BOB.id]: "guest" }
  await run(Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    for (const [index, person] of [MAINT, ALICE, BOB].entries()) {
      yield* sql`INSERT INTO people (id, github_id, github_login) VALUES (${person.id}, ${3000 + index}, ${person.login}) ON CONFLICT (id) DO NOTHING`
    }
    yield* sql`INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES (${CLIENT}, 'Claude Code', ARRAY['http://127.0.0.1/callback']) ON CONFLICT (client_id) DO NOTHING`
    yield* sql`TRUNCATE mcp_tokens, one_time_auth_tokens, mcp_oauth_codes, cloud_objects, changeset_stacks, mythical_commits, repo_contributors, feed_documents CASCADE`
  }))
})

/** The token a person approves for an agent in the browser: 30 days unless `seconds` says otherwise. */
const approve = async (person: Person, seconds = 30 * 86_400) => {
  const token = `sma_${(++issued).toString(16).padStart(64, "0")}`
  const [row] = await query<{ id: string }>((sql) => sql`
    INSERT INTO mcp_tokens (person_id, client_id, client_name, token_sha256, scopes, expires_at)
    VALUES (${person.id}::uuid, ${CLIENT}, 'Claude Code', ${digestSync(token)}, ARRAY['mcp:read', 'mcp:write'], clock_timestamp() + make_interval(secs => ${seconds}))
    RETURNING id::text AS id`)
  return { id: row!.id, token }
}

const service = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const database = Layer.succeed(SqlClient.SqlClient, sql)
  const auth = yield* makeMcpAuthService({
    database,
    sessions: Sessions.of({ resolve: Effect.succeedNone }),
    resolveRole: (actor) => Effect.sync(() => roles[actor.subject.id] ?? null),
    isRepoPublic: () => Effect.succeed(true),
  })
  return { auth, database }
})

/** One tool call as the endpoint makes it: the tool's JSON, or the code it was refused with. */
const call = (token: string, name: CloudFactoryToolName, args: Record<string, unknown>, r2?: R2ByteBacking) =>
  run(Effect.gen(function* () {
    const { auth, database } = yield* service
    const request = HttpServerRequest.fromWeb(new Request(`${ORIGIN}/acme/tool/mcp`, { headers: { authorization: `Bearer ${token}` } }))
    const caller = yield* auth.authenticate(request, "github/acme/tool")
    if (caller._tag !== "Authenticated") return { refused: caller._tag === "Rejected" ? caller.code : "anonymous" }
    const answer = yield* Effect.result(callCloudFactoryTool(
      name,
      args,
      { principal: Option.some(caller.principal), defaultRepo: REPO, requestId: "1", origin: ORIGIN },
      { database, policy: { admins: new Set() }, r2 },
      auth,
    ))
    if (answer._tag === "Success") return JSON.parse(answer.success.content[0]!.text) as Record<string, any>
    return { refused: answer.failure instanceof McpToolError ? answer.failure.code : "defect", message: answer.failure.message }
  }))

const revoke = (person: Person, id: string) => run(Effect.flatMap(service, ({ auth }) => auth.revokeToken(person.id, id)))
const redeem = (token: string) => run(Effect.result(redeemOneTimeToken({ origin: ORIGIN, token })))
const redeemed = async (token: string) => {
  const answer = await redeem(token)
  if (answer._tag === "Failure") throw answer.failure
  return answer.success
}
const mintFor = async (token: string, args: Record<string, unknown> = {}) => {
  const minted = await call(token, "auth_one_time_mint", args)
  expect(minted).toMatchObject({ oneTimeToken: expect.stringMatching(/^smot_/) })
  return minted.oneTimeToken as string
}

describe("a one-time token belongs to the token that minted it", () => {
  test("revoking an agent's token ends the token it issued and the one-time token it still holds", async () => {
    const agent = await approve(ALICE)
    const child = await redeemed(await mintFor(agent.token))
    const outstanding = await mintFor(agent.token)
    expect(await call(child.accessToken, "artifact_list", {})).toMatchObject({ objects: [] })

    expect(await revoke(ALICE, agent.id)).toBe(true)

    expect(await call(child.accessToken, "artifact_list", {})).toEqual({ refused: "token_revoked" })
    expect(await redeem(outstanding)).toMatchObject({ _tag: "Failure", failure: { code: "invalid_token" } })
  })

  test("revoking one agent's token leaves the person's other tokens working", async () => {
    const [first, second] = [await approve(ALICE), await approve(ALICE)]
    const child = await redeemed(await mintFor(second.token))
    expect(await revoke(ALICE, first.id)).toBe(true)
    expect(await call(second.token, "artifact_list", {})).toMatchObject({ objects: [] })
    expect(await call(child.accessToken, "artifact_list", {})).toMatchObject({ objects: [] })
  })

  test("a redeemed token can't mint its successor, for an agent's token or a person's", async () => {
    const fromAgent = await redeemed(await mintFor((await approve(ALICE)).token, { purpose: "agent" }))
    const fromPerson = await redeemed((await run(mintOneTimeToken({
      origin: ORIGIN, ...REPO, personId: MAINT.id, login: MAINT.login, role: "maintainer", purpose: "sandbox",
    }))).oneTimeToken)
    for (const child of [fromAgent, fromPerson]) {
      expect(await call(child.accessToken, "auth_one_time_mint", { purpose: "agent" })).toMatchObject({ refused: "forbidden" })
    }
  })

  test("an issued token never outlives its parent, and an expired parent issues nothing", async () => {
    const agent = await approve(ALICE, 600)
    const [first, second] = [await mintFor(agent.token), await mintFor(agent.token)]
    const child = await redeemed(first)
    const [row] = await query<{ capped: boolean }>((sql) => sql`
      SELECT c.expires_at <= p.expires_at AS capped FROM mcp_tokens c, mcp_tokens p
      WHERE c.id = ${child.tokenId}::uuid AND p.id = ${agent.id}::uuid`)
    expect(row).toEqual({ capped: true })

    await query((sql) => sql`UPDATE mcp_tokens SET expires_at = clock_timestamp() - interval '1 second' WHERE id = ${agent.id}::uuid RETURNING id`)
    expect(await redeem(second)).toMatchObject({ _tag: "Failure", failure: { code: "invalid_token" } })
  })

  test("a revocation that meets a redemption midway still ends the token it issues", async () => {
    const agent = await approve(ALICE)
    const oneTime = await mintFor(agent.token)
    const child = await run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const { auth } = yield* service
      const redeemedInside = yield* Deferred.make<void>()
      const redemption = yield* Effect.forkChild(sql.withTransaction(Effect.gen(function* () {
        const answer = yield* redeemOneTimeToken({ origin: ORIGIN, token: oneTime })
        yield* Deferred.succeed(redeemedInside, undefined)
        yield* Effect.sleep("300 millis")
        return answer
      })))
      yield* Deferred.await(redeemedInside)
      expect(yield* auth.revokeToken(ALICE.id, agent.id)).toBe(true)
      return yield* Fiber.join(redemption)
    }))
    expect(await call(child.accessToken, "artifact_list", {})).toEqual({ refused: "token_revoked" })
  })

  test("redemption waits for the lock OAuth issuing holds, so the two share one token cap", async () => {
    const oneTime = await mintFor((await approve(ALICE)).token)
    const order = await run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const seen: Array<string> = []
      const held = yield* Deferred.make<void>()
      const issuing = yield* Effect.forkChild(sql.withTransaction(Effect.gen(function* () {
        yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`mcp-tokens:${ALICE.id}`}, 0))`
        yield* Deferred.succeed(held, undefined)
        yield* Effect.sleep("400 millis")
        seen.push("issued")
      })))
      yield* Deferred.await(held)
      yield* redeemOneTimeToken({ origin: ORIGIN, token: oneTime })
      seen.push("redeemed")
      yield* Fiber.join(issuing)
      return seen
    }))
    expect(order).toEqual(["issued", "redeemed"])
  })

  test("minting clears the person's records 30 days after they expire, and nobody else's", async () => {
    const agent = await approve(ALICE)
    const old = await approve(ALICE, -31 * 86_400)
    const recent = await approve(ALICE, -29 * 86_400)
    const other = await approve(BOB, -31 * 86_400)
    for (const [person, digit] of [[ALICE, "a"], [BOB, "b"]] as const) {
      await query((sql) => sql`
        INSERT INTO mcp_oauth_codes (code_sha256, person_id, client_id, redirect_uri, scopes, code_challenge, expires_at)
        VALUES (${digit.repeat(64)}, ${person.id}::uuid, ${CLIENT}, 'http://127.0.0.1/callback', ARRAY['mcp:read'], ${"c".repeat(43)}, clock_timestamp() - interval '31 days') RETURNING code_sha256`)
      await query((sql) => sql`
        INSERT INTO one_time_auth_tokens (token_sha256, repo_id, person_id, minted_by_login, purpose, execution_trust, scopes, client_name, expires_at)
        VALUES (${digit.repeat(64)}, 'github/acme/tool', ${person.id}::uuid, ${person.login}, 'agent', 'untrusted_contributor', ARRAY['mcp:read'], 'x', clock_timestamp() - interval '31 days') RETURNING id`)
    }
    await mintFor(agent.token)
    const left = await query<{ id: string }>((sql) => sql`SELECT id::text AS id FROM mcp_tokens`)
    expect(left.map((row) => row.id).sort()).toEqual([agent.id, recent.id, other.id].sort())
    expect(left.map((row) => row.id)).not.toContain(old.id)
    expect(await query((sql) => sql`SELECT code_sha256 FROM mcp_oauth_codes`)).toEqual([{ code_sha256: "b".repeat(64) }])
    expect(await query((sql) => sql`SELECT person_id::text FROM one_time_auth_tokens WHERE expires_at < now()`)).toEqual([{ person_id: BOB.id }])
  })
})

describe("scopes are the ones asked for", () => {
  const mintOverHttp = (body: unknown) => run(Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const routes = makeRoutes({
      database: Layer.succeed(SqlClient.SqlClient, sql),
      roles: { resolve: () => Effect.succeed({ role: "guest", held: Option.none() }) } as never,
      isPublicRepo: () => Effect.succeed(true),
    })
    const request = new Request(`${ORIGIN}/api/repos/acme/tool/auth/one-time`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })
    const response = yield* (routes.fetch as Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, HttpServerRequest.HttpServerRequest | Sessions>).pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
      Effect.provideService(Sessions, Sessions.of({
        resolve: Effect.succeedSome({ subject: { kind: "person", id: ALICE.id }, role: null, login: ALICE.login }),
      })),
    )
    const web = HttpServerResponse.toWeb(response)
    return { status: web.status, body: yield* Effect.promise(() => web.json()) as Effect.Effect<Record<string, unknown>> }
  }))

  test.each([[[]], [[123]], [["admin:all"]], ["mcp:read"], [null]])("the route refuses scopes %j instead of granting write", async (scopes) => {
    expect(await mintOverHttp({ scopes })).toEqual({ status: 400, body: { error: "invalid_params" } })
  })

  test("the route grants both scopes only when none are named", async () => {
    expect((await mintOverHttp({})).body).toMatchObject({ scopes: ["mcp:read", "mcp:write"] })
    expect((await mintOverHttp({ scopes: ["mcp:read"] })).body).toMatchObject({ scopes: ["mcp:read"] })
  })

  test("the tool refuses a malformed scope list or purpose, and a read-only child can't write", async () => {
    const agent = await approve(ALICE)
    expect(await call(agent.token, "auth_one_time_mint", { scopes: "mcp:read" })).toMatchObject({ refused: "invalid_params" })
    expect(await call(agent.token, "auth_one_time_mint", { purpose: "root" })).toMatchObject({ refused: "invalid_params" })
    expect(await call(agent.token, "auth_one_time_mint", { scopes: [] })).toMatchObject({ refused: "forbidden" })
    const child = await redeemed(await mintFor(agent.token, { scopes: ["mcp:read"] }))
    expect(await call(child.accessToken, "artifact_put", { key: "x", content: "x" })).toMatchObject({ refused: "forbidden" })
  })
})

describe("trust follows the person's live role", () => {
  test("a demoted maintainer's sandbox token loses every trusted write, and regains it with the role", async () => {
    const child = await redeemed(await mintFor((await approve(MAINT)).token))
    expect(child.executionTrust).toBe("trusted_sandbox")
    const cache = () => call(child.accessToken, "artifact_put", { namespace: "cache", key: "k", content: "bytes" })
    expect(await cache()).toMatchObject({ executionTrust: "trusted_sandbox", key: "k" })

    roles[MAINT.id] = "guest"
    expect(await cache()).toMatchObject({ refused: "forbidden" })
    expect(await call(child.accessToken, "mythical_history_record", { position: 1, epic: "e", title: "t" })).toMatchObject({ refused: "forbidden" })
    expect(await call(child.accessToken, "wiki_write", { page: "home.md", markdown: "# Hi" })).toMatchObject({ key: "proposed/maint/home.md", proposedOnly: true })
    expect(await call(child.accessToken, "audit_report_publish", { report: { categories: [] } })).toMatchObject({ key: "untrusted/maint/latest.json", gateEligible: false })

    roles[MAINT.id] = "maintainer"
    expect(await cache()).toMatchObject({ executionTrust: "trusted_sandbox" })
  })
})

describe("a changeset keeps its author", () => {
  const entry = { stackKey: "release", position: 1, branchName: "rel/1", title: "Release 1" }
  const forged = { ...entry, title: "PWNED", branchName: "evil/branch", status: "abandoned" }
  const stored = () => query((sql) => sql`SELECT title, branch_name, status, author_login FROM changeset_stacks`)

  test("a contributor can't rewrite a maintainer's entry or another contributor's", async () => {
    const [maint, alice, bob] = [await approve(MAINT), await approve(ALICE), await approve(BOB)]
    await call(maint.token, "changeset_create", { ...entry, status: "merged", checksPassed: true })
    expect(await call(alice.token, "changeset_create", forged)).toMatchObject({ refused: "forbidden" })
    expect(await stored()).toEqual([{ title: "Release 1", branch_name: "rel/1", status: "merged", author_login: "maint" }])

    await query((sql) => sql`DELETE FROM changeset_stacks RETURNING id`)
    await call(alice.token, "changeset_create", entry)
    expect(await call(bob.token, "changeset_create", forged)).toMatchObject({ refused: "forbidden" })
    expect(await stored()).toEqual([{ title: "Release 1", branch_name: "rel/1", status: "draft", author_login: "alice" }])
  })

  test("a contributor updates their own entry until a maintainer takes it over", async () => {
    const [maint, alice] = [await approve(MAINT), await approve(ALICE)]
    await call(alice.token, "changeset_create", entry)
    expect(await call(alice.token, "changeset_create", { ...entry, title: "Release 1b", status: "merged", checksPassed: true }))
      .toMatchObject({ title: "Release 1b", status: "open", gateStatus: "untrusted_only" })
    expect(await call(maint.token, "changeset_create", { ...entry, status: "verified", checksPassed: true }))
      .toMatchObject({ status: "verified", gateStatus: "passed", authorLogin: "alice" })
    expect(await call(alice.token, "changeset_create", forged)).toMatchObject({ refused: "forbidden" })
  })

  test("one stack lists all of its 500 positions, and a position outside them is the caller's mistake", async () => {
    const maint = await approve(MAINT)
    await query((sql) => sql`
      INSERT INTO changeset_stacks (repo_id, stack_key, position, title, branch_name, author_login)
      SELECT 'github/acme/tool', 'release', n, 'Step ' || n, 'rel/' || n, 'maint' FROM generate_series(1, 500) n RETURNING id`)
    const listed = await call(maint.token, "changeset_stack_list", { stackKey: "release" })
    expect(listed.changesets.map((changeset: { position: number }) => changeset.position)).toEqual(Array.from({ length: 500 }, (_, index) => index + 1))
    for (const position of [0, 501, 1.5]) {
      expect(await call(maint.token, "changeset_create", { ...entry, position })).toMatchObject({ refused: "invalid_params" })
    }
  })
})

describe("a refusal says whether to change the call or try again", () => {
  const outage = () => Effect.fail(new ObjectStoreError({ code: "unavailable", message: "R2 is down" }))
  const down = { put: outage, get: outage, delete: outage } as unknown as R2ByteBacking

  test("storage that is down answers unavailable from every tool that writes or reads it", async () => {
    const maint = await approve(MAINT)
    await call(maint.token, "wiki_write", { page: "home.md", markdown: "# Hi" })
    expect(await call(maint.token, "artifact_put", { key: "x", content: "x" }, down)).toMatchObject({ refused: "unavailable" })
    expect(await call(maint.token, "wiki_write", { page: "home.md", markdown: "# Hi" }, down)).toMatchObject({ refused: "unavailable" })
    expect(await call(maint.token, "audit_report_publish", { report: {} }, down)).toMatchObject({ refused: "unavailable" })
    expect(await call(maint.token, "wiki_read", { page: "home.md" }, down)).toMatchObject({ refused: "unavailable", message: "R2 is down" })
  })

  test("a bad key answers invalid_params, a missing page not_found, a trusted write forbidden", async () => {
    const [maint, alice] = [await approve(MAINT), await approve(ALICE)]
    expect(await call(maint.token, "wiki_write", { page: "../up", markdown: "# Hi" })).toMatchObject({ refused: "invalid_params" })
    expect(await call(maint.token, "audit_report_publish", { key: "../up", report: {} })).toMatchObject({ refused: "invalid_params" })
    expect(await call(maint.token, "wiki_read", { page: "missing.md" })).toMatchObject({ refused: "not_found" })
    expect(await call(alice.token, "artifact_put", { namespace: "cache", key: "x", content: "x" })).toMatchObject({ refused: "forbidden" })
  })

  test("a wiki page whose live copy failed says so, and a retry finishes it", async () => {
    const maint = await approve(MAINT)
    const write = () => call(maint.token, "wiki_write", { page: "home.md", markdown: "# Hi" })
    await query((sql) => sql`ALTER TABLE feed_documents RENAME TO feed_documents_away`)
    try {
      expect(await write()).toMatchObject({ refused: "unavailable", message: expect.stringContaining("stored at home.md") })
    } finally {
      await query((sql) => sql`ALTER TABLE feed_documents_away RENAME TO feed_documents`)
    }
    expect(await write()).toMatchObject({ key: "home.md", proposedOnly: false })
    expect(await query((sql) => sql`SELECT name FROM feed_documents`)).toEqual([{ name: "wiki/home.md" }])
  })
})
