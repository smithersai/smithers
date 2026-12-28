import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { describe, expect, it } from "vitest"
import * as JsonSchema from "../src/JsonSchema.ts"
import * as Keys from "../src/Keys.ts"
import * as Load from "../src/Load.ts"
import * as Manifest from "../src/Manifest.ts"

const manifestOf = (contributes: unknown) => ({
  apiVersion: 1,
  id: "queue",
  version: "1.0.0",
  title: "Queue",
  description: "A queue.",
  requires: { api: "^1.0.0" },
  capabilities: [],
  uses: ["demo/run"],
  contributes
})

const viewOf = (extra: Readonly<Record<string, unknown>>) => ({
  id: "queue/list",
  title: "List",
  scope: "app",
  path: "",
  sizes: ["full"],
  minimum: "anyone",
  render: { kind: "blocks", blocks: [] },
  ...extra
})

describe("text beside a $ref", () => {
  const defs = { Note: { type: "string", title: "Note", description: "Any note" } }
  const resolve = (schema: JsonSchema.Json) => JsonSchema.resolve(schema, defs, "payload")

  it("overrides the definition's text for that use only", async () => {
    const resolved = await Effect.runPromise(resolve({
      type: "object",
      properties: {
        first: { $ref: "#/$defs/Note", title: "Reviewer note" },
        second: { $ref: "#/$defs/Note", description: "The author's note" },
        third: { $ref: "#/$defs/Note" }
      }
    }))
    expect(resolved.properties).toEqual({
      first: { type: "string", title: "Reviewer note", description: "Any note" },
      second: { type: "string", title: "Note", description: "The author's note" },
      third: { type: "string", title: "Note", description: "Any note" }
    })
  })

  it.each(["title", "description"])("refuses a non-string %s as it does without a $ref", async (key) => {
    const plain = await Effect.runPromise(Effect.flip(resolve({ [key]: 42 })))
    const beside = await Effect.runPromise(Effect.flip(resolve({ $ref: "#/$defs/Note", [key]: 42 })))
    expect(beside.reason).toBe("invalid")
    expect(beside.path).toBe(plain.path)
  })
})

describe("args against a payload union", () => {
  const payload: JsonSchema.Resolved = {
    oneOf: [
      { properties: { kind: { const: "a" }, x: { type: "string" } }, required: ["kind", "x"] },
      { properties: { kind: { const: "b" } }, required: ["kind"] }
    ]
  }
  const host: Load.HostFacts = {
    api: Manifest.PLUGIN_API,
    points: ["views", "commands"],
    catalog: new Map([
      ["demo/run", { capabilities: [], minimum: "anyone", personOnly: false, system: false, payload }]
    ]),
    queries: new Map(),
    tierCap: { "built-in": () => true, repository: () => true, personal: () => true }
  }
  const load = (contributes: unknown) =>
    Effect.runPromise(Load.load(host, [{ tier: "built-in", manifest: manifestOf(contributes) }]))
  const eventWith = (args: unknown, extra: Readonly<Record<string, unknown>> = {}) =>
    load({ views: [viewOf({ events: [{ name: "act", flow: "demo/run", args, ...extra }] })] })
  const commandWith = (args: unknown) =>
    load({ commands: [{ id: "queue/go", flow: "demo/run", title: "Go", minimum: "anyone", args }] })

  it("refuses literal args no member admits, for events and commands alike", async () => {
    const event = await eventWith({ kind: "a" })
    expect(event.refused).toMatchObject([{ reason: "invalid", path: "contributes.views[0].events[0].args" }])
    const command = await commandWith({ kind: "a" })
    expect(command.refused).toMatchObject([{ reason: "invalid", path: "contributes.commands[0].args" }])
  })

  it("loads literal args one member admits", async () => {
    expect((await eventWith({ kind: "a", x: "ok" })).refused).toEqual([])
    expect((await commandWith({ kind: "a", x: "ok" })).refused).toEqual([])
  })

  it("does not validate unfilled references as values", async () => {
    const loaded = await eventWith(
      { kind: "a", x: "$event.x" },
      { payload: { type: "object", properties: { x: { type: "string" } } } }
    )
    expect(loaded.refused).toEqual([])
  })
})

describe("a slash typed with Shift", () => {
  const matches = (binding: string, shift: boolean): boolean =>
    Keys.match(
      Result.getOrThrow(Keys.parse(binding)),
      [{ key: "/", meta: false, ctrl: false, alt: false, shift }],
      { mac: false }
    ).matched

  it("matches a plain slash with or without Shift", () => {
    expect(matches("/", true)).toBe(true)
    expect(matches("/", false)).toBe(true)
  })

  it("still needs Shift for shift+/", () => {
    expect(matches("shift+/", true)).toBe(true)
    expect(matches("shift+/", false)).toBe(false)
  })
})

describe("view sizes", () => {
  const decode = (sizes: ReadonlyArray<string>) => Manifest.decode(manifestOf({ views: [viewOf({ sizes })] }))

  it("refuses a repeated size", async () => {
    const refused = await Effect.runPromise(Effect.flip(decode(["side", "side"])))
    expect(refused.reason).toBe("invalid")
    expect(refused.path).toBe("contributes.views[0].sizes")
  })

  it("admits one of each", async () => {
    const manifest = await Effect.runPromise(decode(["inline", "side", "full"]))
    expect(manifest.contributes?.views?.[0]?.sizes).toEqual(["inline", "side", "full"])
  })
})

// A card shares the view's size contract.
describe("card sizes", () => {
  it("refuses a repeated size", async () => {
    const card = { kind: "queue/card", payload: {}, sizes: ["full", "full"], render: { kind: "blocks", blocks: [] } }
    const refused = await Effect.runPromise(Effect.flip(Manifest.decode(manifestOf({ cards: [card] }))))
    expect(refused.path).toBe("contributes.cards[0].sizes")
  })
})
