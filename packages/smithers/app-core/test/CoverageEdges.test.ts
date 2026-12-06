import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import * as Cause from "../src/CauseReceipt.ts"
import * as CliAdapter from "../src/CliAdapter.ts"
import * as Core from "../src/Core.ts"
import * as GuiAdapter from "../src/GuiAdapter.ts"
import * as McpAdapter from "../src/McpAdapter.ts"
import * as Principal from "../src/Principal.ts"

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect)

const baseGrants: Record<string, Principal.Grant> = {
  "person-sess": {
    kind: "gui",
    door: "person",
    subject: "alice",
    session: "s-person",
    capabilities: ["read", "write", "cause"],
    ceiling: ["read", "write", "cause"]
  },
  "agent-cli": {
    kind: "incur",
    subject: "alice",
    session: "s-agent",
    capabilities: ["read", "write", "cause"]
  },
  "agent-mcp": {
    kind: "mcp",
    subject: "alice",
    session: "s-mcp",
    capabilities: ["read", "write", "cause"]
  },
  "frame-sess": {
    kind: "gui",
    door: "frame",
    plugin: "plugin-undef",
    subject: "alice",
    session: "s-frame",
    capabilities: ["read"]
  }
}

describe("app-core coverage edge cases", () => {
  it("exercises Principal evidence validation, receipt expiry pruning, non-person redeem, and malformed grants", async () => {
    let nowMs = 1_000
    const verify = Principal.sessions(
      {
        ...baseGrants,
        "bad-door": {
          kind: "gui",
          door: "unknown" as unknown as "person",
          subject: "alice",
          session: "s-bad",
          capabilities: []
        }
      },
      { "plugin-undef": undefined as unknown as ReadonlyArray<string> }
    )
    const credentials = Principal.make({ verify, now: () => nowMs })

    // Invalid incur evidence (non-string sessionFile)
    const badIncur = await run(
      Effect.result(credentials.mint({ kind: "incur", sessionFile: 123 as unknown as string }))
    )
    expect(badIncur._tag).toBe("Failure")

    // Frame grant whose plugin entry in plugins map is undefined
    const framePrincipal = await run(
      credentials.mint({ kind: "gui", door: "frame", session: "frame-sess", plugin: "plugin-undef" })
    )
    expect(credentials.authority(framePrincipal)?.capabilities).toEqual([])

    // Person grant with ceiling defined
    const person = await run(credentials.mint({ kind: "gui", door: "strip", session: "person-sess" }))
    expect(credentials.authority(person)?.capabilities).toEqual(["read", "write", "cause"])

    // Malformed gui grant door class
    const badDoor = await run(
      Effect.result(credentials.mint({ kind: "gui", door: "strip", session: "bad-door" }))
    )
    expect(badDoor._tag).toBe("Failure")
    if (badDoor._tag === "Failure") expect(badDoor.failure.reason).toBe("unknown_door")

    // Receipt pruning: keep unexpired, prune expired when issuing subsequent receipts
    const r1 = await run(credentials.receipt(person, { operation: "op/a", target: "t1" }))
    nowMs += 1_000
    const r2 = await run(credentials.receipt(person, { operation: "op/b", target: "t2" }))
    nowMs += 60_000
    const r3 = await run(credentials.receipt(person, { operation: "op/c", target: "t3" }))
    expect([r1, r2, r3].every((token) => token.length > 0)).toBe(true)

    // Non-person principal minted by the same issuer attempting to redeem a receipt
    const agent = await run(credentials.mint({ kind: "incur", sessionFile: "agent-cli" }))
    const agentRedeem = await run(
      Effect.result(credentials.redeem(r3, agent, { operation: "op/c", target: "t3" }))
    )
    expect(agentRedeem._tag).toBe("Failure")
    if (agentRedeem._tag === "Failure") expect(agentRedeem.failure.reason).toBe("not_a_person")
  })

  it("exercises Core copyOf edges, initialRows/initialReceipts/causeCapabilities, commit Committed & Duplicate, Core.call with receipt, and revoked live listener", async () => {
    let allowAuthority = true
    const baseCreds = Principal.make({ verify: Principal.sessions(baseGrants) })
    const credentials: Principal.Credentials = {
      mint: baseCreds.mint,
      receipt: baseCreds.receipt,
      redeem: baseCreds.redeem,
      authority: (principal) => (allowAuthority ? baseCreds.authority(principal) : undefined)
    }

    // Registration with non-finite number fails copyOf -> invalid_registration
    const badMeta = await run(
      Effect.result(
        Core.make({
          credentials,
          flows: [{
            tag: "demo/bad",
            title: "Bad",
            payload: { type: "object", properties: { n: { type: "number", minimum: Number.NaN } } },
            run: () => ({ ok: true })
          }]
        })
      )
    )
    expect(badMeta._tag).toBe("Failure")

    // Commit callback exercising both Committed and Duplicate branches, plus initialRows, initialReceipts, causeCapabilities
    let commitMode: "Committed" | "Duplicate" = "Committed"
    let savedRun: Core.Requested | undefined
    const seedReceipt: Cause.CauseReceipt = {
      outputRef: "ref:seed-1",
      runId: "run-seed",
      nodeId: "node-seed",
      attempt: 1,
      journalSeq: 1,
      planRef: { origin: "direct" },
      promptHash: "sha256:seed"
    }
    const engine = await run(
      Core.make({
        credentials,
        causeCapabilities: ["cause"],
        initialJournalSeq: 2,
        initialRows: [
          { collection: "items", key: "k1", row: { v: null, opt: undefined as unknown as Core.Json } },
          { collection: "items", key: "k2", row: { v: 2 } }
        ],
        initialReceipts: [{ receipt: seedReceipt, owner: "alice" }],
        commit: (_output, atSequence) =>
          Effect.sync(() => {
            if (commitMode === "Committed") {
              savedRun = atSequence(10)
              return { _tag: "Committed" as const, run: savedRun }
            }
            return { _tag: "Duplicate" as const, run: savedRun! }
          }),
        flows: [
          {
            tag: "demo/save",
            title: "Save",
            payload: {
              type: "object",
              properties: {
                flag: { type: "boolean", description: "Toggle flag" },
                note: { type: "string" }
              },
              additionalProperties: false
            },
            capabilities: ["write"],
            protected: true,
            run: (payload, tx) => {
              tx.put("items", "k3", { flag: payload["flag"] ?? null })
              return { saved: payload["flag"] ?? null }
            }
          }
        ],
        projections: [
          { name: "items/list", title: "Items", collection: "items", capabilities: ["read"] }
        ]
      })
    )

    const person = await run(credentials.mint({ kind: "gui", door: "strip", session: "person-sess" }))
    const core = engine.bind(person)

    // Schema failure when schema.required is undefined
    const invalidPayload = await run(
      Effect.result(core.submit({ operation: "demo/save", payload: { unknown: 1 } }))
    )
    expect(invalidPayload._tag).toBe("Failure")

    // Core.call with receipt (Committed)
    const promptHash = await run(Cause.promptHash("demo/save", { flag: true }))
    const receipt1 = await run(credentials.receipt(person, { operation: "demo/save", target: promptHash }))
    const committed = await run(Core.call(core, "demo/save", { flag: true }, receipt1))
    expect("journalSeq" in committed && committed.journalSeq).toBe(10)

    // Core.call with receipt (Duplicate)
    commitMode = "Duplicate"
    const receipt2 = await run(credentials.receipt(person, { operation: "demo/save", target: promptHash }))
    const dup = await run(Core.call(core, "demo/save", { flag: true }, receipt2))
    expect("journalSeq" in dup && dup.journalSeq).toBe(10)

    // Live changes listener skips emit cleanly when readNow returns CoreError after revocation
    const stream = core.changes({ query: "items/list" }, "10")
    const fiber = Effect.runFork(Stream.runDrain(stream))
    await new Promise((resolve) => setTimeout(resolve, 20))
    commitMode = "Committed"
    const receipt3 = await run(credentials.receipt(person, { operation: "demo/save", target: promptHash }))
    // Revoke authority right before commit publishes? Instead trigger a second listener emit while revoked:
    const core2 = engine.bind(person)
    const stream2 = core2.changes({ query: "items/list" }, "0")
    allowAuthority = false
    const fiber2 = Effect.runFork(Stream.runDrain(stream2))
    await new Promise((resolve) => setTimeout(resolve, 10))
    allowAuthority = true
    await run(Core.call(core, "demo/save", { flag: true }, receipt3))
    // Now start a fresh stream and revoke during publish using a second person principal
    const person2 = await run(credentials.mint({ kind: "gui", door: "strip", session: "person-sess" }))
    const revokeMe = await run(credentials.mint({ kind: "gui", door: "strip", session: "person-sess" }))
    const selectiveCreds: Principal.Credentials = {
      mint: baseCreds.mint,
      receipt: baseCreds.receipt,
      redeem: baseCreds.redeem,
      authority: (p) => (p === revokeMe && !allowAuthority ? undefined : baseCreds.authority(p))
    }
    const engine2 = await run(
      Core.make({
        credentials: selectiveCreds,
        flows: [{
          tag: "demo/write",
          title: "Write",
          payload: { type: "object", properties: {} },
          capabilities: ["write"],
          run: (_p, tx) => {
            tx.put("items", "a", { ok: true })
            return { ok: true }
          }
        }],
        projections: [{ name: "items/list", title: "Items", collection: "items", capabilities: ["read"] }]
      })
    )
    const subFiber = Effect.runFork(Stream.runDrain(engine2.bind(revokeMe).changes({ query: "items/list" }, "0")))
    await new Promise((resolve) => setTimeout(resolve, 20))
    allowAuthority = false
    await run(engine2.bind(person2).submit({ operation: "demo/write", payload: {} }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await run(Effect.all([Fiber.interrupt(fiber), Fiber.interrupt(fiber2), Fiber.interrupt(subFiber)]))
  })

  it("exercises CliAdapter, McpAdapter, and GuiAdapter remaining branches", async () => {
    const credentials = Principal.make({
      verify: Principal.sessions(baseGrants, { "plugin-undef": ["read", "write"] })
    })
    const engine = await run(
      Core.make({
        credentials,
        flows: [
          {
            tag: "demo/toggle",
            title: "Toggle",
            payload: {
              type: "object",
              properties: {
                enabled: { type: "boolean", description: "Whether enabled" }
              },
              required: ["enabled"],
              additionalProperties: false
            },
            capabilities: ["write"],
            run: (payload) => ({ enabled: payload["enabled"] ?? false })
          }
        ],
        projections: [
          { name: "items/list", title: "Items", collection: "items", capabilities: ["read"] }
        ]
      })
    )

    // CliAdapter: field description, boolean "true", "false", invalid, and skill with zero personOnly entries
    const cli = await run(CliAdapter.make({ engine, evidence: { kind: "incur", sessionFile: "agent-cli" } }))
    const trueExit = await run(cli.run(["demo/toggle", "--enabled", "true"]))
    expect(trueExit.exitCode).toBe(0)
    const falseExit = await run(cli.run(["demo/toggle", "--enabled", "false"]))
    expect(falseExit.exitCode).toBe(0)
    const badBoolExit = await run(cli.run(["demo/toggle", "--enabled", "maybe"]))
    expect(badBoolExit.exitCode).toBe(2)
    const skillText = await run(cli.skill)
    expect(skillText).not.toContain("## Person-only")

    // CliAdapter: skill with protected entry that has no explicit personOnly string (falls back to title)
    const untitledProtectedCore: Core.CoreApi = {
      catalog: () =>
        Effect.succeed({
          entries: [
            {
              kind: "flow",
              tag: "demo/protected",
              title: "Protected Title",
              description: "Protected desc",
              payload: { type: "object", properties: {} },
              capabilities: ["write"],
              protected: true,
              readOnly: false
            }
          ]
        }),
      submit: () => Effect.fail(new Core.CoreError({ reason: "unauthorized", target: "submit", detail: "unused" })),
      read: () => Effect.fail(new Core.CoreError({ reason: "unauthorized", target: "read", detail: "unused" })),
      changes: () => Stream.fail(new Core.CoreError({ reason: "unauthorized", target: "changes", detail: "unused" }))
    }
    const protectedCli = await run(
      CliAdapter.make({
        engine: { ...engine, openIncur: () => Effect.succeed(untitledProtectedCore) },
        evidence: { kind: "incur", sessionFile: "agent-cli" }
      })
    )
    const protectedSkill = await run(protectedCli.skill)
    expect(protectedSkill).toContain("- `demo/protected`: Protected Title")

    // Failing catalog for CliAdapter.run and McpAdapter tools/list + tools/call
    const failingCore: Core.CoreApi = {
      catalog: () => Effect.fail(new Core.CoreError({ reason: "unauthorized", target: "catalog", detail: "revoked" })),
      submit: () => Effect.fail(new Core.CoreError({ reason: "unauthorized", target: "submit", detail: "revoked" })),
      read: () => Effect.fail(new Core.CoreError({ reason: "unauthorized", target: "read", detail: "revoked" })),
      changes: () => Stream.fail(new Core.CoreError({ reason: "unauthorized", target: "changes", detail: "revoked" }))
    }
    const failingEngine: Core.Engine = {
      ...engine,
      openIncur: () => Effect.succeed(failingCore),
      openMcp: () => Effect.succeed(failingCore)
    }
    const failingCli = await run(
      CliAdapter.make({ engine: failingEngine, evidence: { kind: "incur", sessionFile: "agent-cli" } })
    )
    const failedCliRun = await run(failingCli.run(["demo/toggle"]))
    expect(failedCliRun.exitCode).toBe(1)

    const failingMcp = await run(
      McpAdapter.make({ engine: failingEngine, evidence: { kind: "mcp", transport: "stdio", tokenRef: "agent-mcp" } })
    )
    const failedList = await run(failingMcp.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })))
    expect(failedList).toContain("-32603")
    const failedCall = await run(
      failingMcp.handle(
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "demo_toggle" } })
      )
    )
    expect(failedCall).toContain("unauthorized")

    // GuiAdapter: two subscribers on live() — unsubscribing one keeps fiber alive until second unsubscribes
    const gui = await run(
      GuiAdapter.make({
        engine,
        frame: { session: "frame-sess", plugin: "plugin-undef" },
        person: { session: "person-sess" }
      })
    )
    const live = await run(gui.queries.live("items/list"))
    const unsub1 = live.subscribe(() => {})
    const unsub2 = live.subscribe(() => {})
    unsub1()
    unsub2()
    expect(live.current()).toEqual([])
  })
})
