import { Uphill } from "@smthrs/rpc"
import { Effect, Exit, Layer, Option } from "effect"
import { SqlClient } from "effect/sql"
import { beforeEach, expect, it } from "vitest"
import { testFile } from "../test/harness.ts"
import { callCloudFactoryTool } from "./CloudFactoryTools.vibe"
import type { McpAuthService, McpPrincipal } from "./Contract.vibe"

const runtime = testFile("audit_report_shape")

const principal: McpPrincipal = {
  tokenId: "tok-alice",
  personId: "person-alice",
  login: "alice",
  clientName: "MCP",
  repoScope: null,
  scopes: ["mcp:read", "mcp:write"],
  actor: { subject: { kind: "person", id: "person-alice" }, role: "maintainer", login: "alice", act: { kind: "agent", id: "mcp:tok-alice" } },
}
const access = { owner: "acme", name: "app", repoId: "github/acme/app", role: "maintainer", isPublic: true } as const
const auth: McpAuthService["Service"] = {
  authenticate: () => Effect.succeed({ _tag: "Authenticated", principal }),
  resolveRepoAccess: () => Effect.succeed(access),
  requireWriteAccess: () => Effect.succeed({ principal, access }),
  listTokens: () => Effect.succeed([]),
  revokeToken: () => Effect.succeed(false),
  handleOAuthOrTokenRoute: () => Effect.succeed(Option.none()),
}

const publish = (report: unknown) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* callCloudFactoryTool(
      "audit_report_publish",
      { report, commitSha: "1dd29e1c4a0f8b2d" },
      {
        principal: Option.some(principal),
        defaultRepo: { owner: "acme", name: "app" },
        requestId: "req-1",
        origin: "https://smithers.sh",
      },
      { database: Layer.succeed(SqlClient.SqlClient, sql), policy: { opsRepositories: new Set(), admins: new Set() } },
      auth,
    )
  })

const stored = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const objects = yield* sql<{ sha256: string }>`SELECT sha256 FROM cloud_objects WHERE namespace = 'audit-report'`
  const feeds = yield* sql<{ name: string; body: unknown }>`SELECT name, body FROM feed_documents ORDER BY name`
  return { objects, feeds }
})

beforeEach(() =>
  runtime.runPromise(
    Effect.flatMap(SqlClient.SqlClient, (sql) => sql`TRUNCATE feed_documents, cloud_objects RESTART IDENTITY`),
  ),
)

const GOOD = { categories: [{ id: "speed", title: "Speed", score: 96, metrics: [] }] }

it("refuses a report the scorecard can't read, names what to fix, and keeps the last good one", async () => {
  await runtime.runPromise(publish(GOOD))
  const before = await runtime.runPromise(stored)
  expect(before.objects).toHaveLength(1)
  expect(before.feeds.map((row) => row.name)).toEqual(["uphill"])
  expect(Uphill.overallScore(Uphill.decodeFeedBody(before.feeds[0]!.body)!.report)).toBe(96)

  for (
    const [report, path] of [
      [{ categories: [{ id: "speed", title: "Speed", score: "96" }] }, "report.categories.0.score"],
      [{ score: 96 }, "report.categories"],
      [{ categories: Array.from({ length: 9 }, () => ({ title: "Speed", score: "96" })) }, "report.categories.0"],
    ] as const
  ) {
    const exit = await runtime.runPromise(Effect.exit(publish(report)))
    const failure = Option.getOrThrow(Exit.findErrorOption(exit)) as { readonly code: string; readonly message: string }
    expect(failure.code).toBe("invalid_params")
    expect(failure.message).toContain(`report isn't an Uphill report. Fix ${path}`)
    expect(failure.message.split(", ").length).toBeLessThanOrEqual(5)
    expect(await runtime.runPromise(stored)).toEqual(before)
  }
})
