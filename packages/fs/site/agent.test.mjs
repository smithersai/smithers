import assert from "node:assert/strict"
import { test } from "node:test"
import { mcp, validChapter, workspaceGuide } from "./agent.mjs"

const tab = "a".repeat(32)
const invite = tab + "-000111222333"
const estimate = { branches: ["oak", "main"], fullBytes: 10, sharedBytes: 4 }
const examples = {
  connect_grove: { invite },
  create_grove_session: {},
  get_grove_state: { tab },
  show_chapter: { tab, chapter: "water" },
  enter_grove: { tab },
  show_subtitle: { tab, text: "A new branch" },
  clear_subtitle: { tab },
  show_repo_estimate: { tab, ...estimate }
}
const request = (method, params = {}) => ({ jsonrpc: "2.0", id: 0, method, params })
const action = (name, args) => request("tools/call", { name, arguments: args })

// A rejected message must never reach the tab. Successful messages must
// dispatch exactly once with the tab ID kept separate from the payload.
async function send(body, expected = [], result = { requested: "water" }) {
  const calls = []
  const record = method => (...args) => {
    calls.push([method, ...args])
    return result
  }
  const response = await mcp(body, { create: record("create"), connect: record("connect"), act: record("act") })
  assert.deepEqual(calls, expected)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("Cache-Control"), "no-store")
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff")
  const reply = await response.json()
  assert.equal(reply.jsonrpc, "2.0")
  assert.equal(reply.id, body?.id ?? null)
  return reply
}

test("MCP negotiates supported versions, answers ping and acknowledges notifications without a body", async () => {
  for (const version of ["2025-11-25", "2025-06-18", "2025-03-26", "unknown"]) {
    const { result } = await send({ ...request("initialize", { protocolVersion: version }), id: "hello" })
    assert.equal(result.protocolVersion, version === "unknown" ? "2025-11-25" : version)
    assert.equal(result.serverInfo.name, "grove")
    assert.deepEqual(result.capabilities, { tools: {} })
  }
  assert.deepEqual((await send({ jsonrpc: "2.0", id: 2, method: "ping" })).result, {})
  const response = await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, {})
  assert.equal(response.status, 202)
  assert.equal(await response.text(), "")
})

test("invalid envelopes, IDs, methods and arguments return the matching RPC error without dispatch", async () => {
  for (const body of [null, {}, { ...request("ping"), jsonrpc: "1.0" }, request(42), request("ping", null),
    request("ping", 1), ...[null, undefined, false, 1.1, 2 ** 53].map(id => ({ ...request("ping"), id }))]) {
    assert.equal((await send(body)).error.code, -32600)
  }
  assert.equal((await send(request("unknown"))).error.code, -32601)
  for (const body of [action("unknown", {}), action("enter_grove"), action("enter_grove", "x"),
    action("create_grove_session", []), action("get_grove_state", { tab, extra: true })]) {
    assert.equal((await send(body)).error.code, -32602)
  }
})

test("every advertised tool accepts its example and rejects every missing, renamed or extra field", async () => {
  const { tools } = (await send(request("tools/list"))).result
  assert.deepEqual(tools.map(t => t.name).sort(), Object.keys(examples).sort())
  for (const { name, inputSchema } of tools) {
    const args = examples[name]
    assert.equal(inputSchema.additionalProperties, false)
    assert.deepEqual(inputSchema.required.toSorted(), Object.keys(args).sort())
    assert.deepEqual(Object.keys(inputSchema.properties).sort(), Object.keys(args).sort())
    const { tab: id, ...payload } = args
    const dispatch = name === "connect_grove" ? ["connect", invite] : name === "create_grove_session"
      ? ["create"] : ["act", id, name, payload]
    const { result } = await send(action(name, args), [dispatch])
    assert.equal(result.isError, false)
    assert.deepEqual(result.structuredContent, { requested: "water" })
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    const invalid = [{ ...args, extra: 0 }]
    for (const field of Object.keys(args)) {
      const { [field]: value, ...rest } = args
      invalid.push(rest, { ...rest, renamed: value }, { ...rest, [field]: null })
    }
    for (const bad of invalid) {
      assert.equal((await send(action(name, bad))).error.code, -32602, name + " " + JSON.stringify(bad))
    }
  }
})

test("state only includes the workspace guide after approval, including after a pending or failed request", async () => {
  for (const state of [{ pending: true }, { error: "Disconnected" }, { paired: true, browserConnected: true }]) {
    const { result } = await send(action("get_grove_state", { tab }), [["act", tab, "get_grove_state", {}]], { ...state })
    const expected = state.paired ? { ...state, guide: workspaceGuide } : state
    assert.equal(result.isError, !!state.error)
    assert.deepEqual(result.structuredContent, expected)
    assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify(expected) }])
  }
})

test("only the five chapters are navigable, while the browser can also report the cover and app", async () => {
  for (const chapter of ["water", "bank", "ferns", "seeds", "forest"]) {
    assert.ok(validChapter(chapter))
    await send(action("show_chapter", { tab, chapter }), [["act", tab, "show_chapter", { chapter }]])
  }
  for (const chapter of ["cover", "app", "unknown", "", 42]) {
    assert.equal(validChapter(chapter), chapter === "cover" || chapter === "app")
    assert.equal((await send(action("show_chapter", { tab, chapter }))).error.code, -32602)
  }
})

test("tab and invitation formats are exact", async () => {
  for (const bad of [tab.slice(1), tab + "f", tab.toUpperCase(), tab + "\n", invite, [tab]]) {
    assert.equal((await send(action("enter_grove", { tab: bad }))).error.code, -32602)
  }
  for (const bad of [tab, invite.slice(1), invite + "f", invite.replace("-", "."), invite.toUpperCase(), [invite]]) {
    assert.equal((await send(action("connect_grove", { invite: bad }))).error.code, -32602)
  }
})

test("caption limits count Unicode code points and reject links, markup and control characters", async () => {
  for (const text of ["🌱", "🌳".repeat(180)]) {
    await send(action("show_subtitle", { tab, text }), [["act", tab, "show_subtitle", { text }]])
  }
  for (const text of ["", "   ", "🌳".repeat(181), "two\nlines", "a\u200bb", "a<b", "b>a", "WWW.example.org", "https://example.org", 1]) {
    assert.equal((await send(action("show_subtitle", { tab, text }))).error.code, -32602)
  }
})

test("repo estimates preserve exact safe byte counts and accept one to three bounded labels", async () => {
  const check = async (patch, accepted) => {
    const payload = { ...estimate, ...patch }
    const reply = await send(action("show_repo_estimate", { tab, ...payload }),
      accepted ? [["act", tab, "show_repo_estimate", payload]] : [])
    assert.equal(reply.error?.code, accepted ? undefined : -32602, JSON.stringify(patch))
  }
  for (const branches of [["a"], ["森/枝-2", "x".repeat(96), "fix+bug#42@dev"]]) await check({ branches }, true)
  for (const branches of [[], ["a", "b", "c", "d"], ["x".repeat(97)], [""], ["a b"], ["a\nb"], [0], "main"]) {
    await check({ branches }, false)
  }
  const counts = [-1, 0, 0.5, 1, 2, 3, Number.MAX_SAFE_INTEGER, 2 ** 53, "1"]
  const valid = new Set([1, 2, 3, Number.MAX_SAFE_INTEGER])
  for (const fullBytes of counts) for (const sharedBytes of counts) {
    await check({ fullBytes, sharedBytes }, valid.has(fullBytes) && valid.has(sharedBytes) && fullBytes >= sharedBytes)
  }
})
