import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as Events from "../src/ModelEvent.ts"
import { type AssistantContentPart, AssistantMessage } from "../src/ModelRequest.ts"
import * as Pricing from "../src/Pricing.ts"

type Update =
  | Events.ToolCallStart
  | Events.ToolCallDelta
  | Events.ToolCallEnd
  | Events.ThinkingStart
  | Events.ThinkingDelta
type Step = readonly [event: Update, snapshot: AssistantContentPart]

// Each block has its own expected snapshot at every possible interruption.
// An explicit empty end replaces partial arguments. An omitted end value
// preserves the accumulated fragments, including their original whitespace.
// A provider can repeat thinking-start with a longer signature after sending text.
const read = { type: "tool-call", id: "a", name: "read" } as const
const write = { type: "tool-call", id: "b", name: "write" } as const
const blocks: ReadonlyArray<ReadonlyArray<Step>> = [
  [
    [{ type: "tool-call-start", id: "a", name: "read" }, { ...read, arguments: "" }],
    [{ type: "tool-call-delta", id: "a", arguments: "{\"x\":" }, { ...read, arguments: "{\"x\":" }],
    [{ type: "tool-call-end", id: "a", arguments: "" }, { ...read, arguments: "" }]
  ],
  [
    [{ type: "tool-call-start", id: "b", name: "write" }, { ...write, arguments: "" }],
    [{ type: "tool-call-delta", id: "b", arguments: "{\"y\":" }, { ...write, arguments: "{\"y\":" }],
    [{ type: "tool-call-delta", id: "b", arguments: " 2}" }, { ...write, arguments: "{\"y\": 2}" }],
    [{ type: "tool-call-end", id: "b" }, { ...write, arguments: "{\"y\": 2}" }]
  ],
  [
    [{ type: "thinking-start", id: "c", signature: "s" }, { type: "thinking", text: "", signature: "s" }],
    [{ type: "thinking-delta", id: "c", text: "why" }, { type: "thinking", text: "why", signature: "s" }],
    [{ type: "thinking-start", id: "c", signature: "sig" }, { type: "thinking", text: "why", signature: "sig" }]
  ]
]

// Stopping at each node includes every prefix exactly once, even the empty one.
function* prefixes(remaining: typeof blocks): Generator<ReadonlyArray<Step>> {
  yield []
  for (const [index, block] of remaining.entries()) {
    const [head, ...tail] = block
    if (head === undefined) continue
    const next = remaining.map((other, i) => i === index ? tail : other)
    for (const suffix of prefixes(next)) yield [head, ...suffix]
  }
}

describe("ModelEvent replay after retry", () => {
  it("keeps the latest snapshot per block in first appearance order at every interruption", () => {
    const previous: ReadonlyArray<Events.ModelEvent> = [
      { type: "text-delta", id: "b", text: "discard" },
      { type: "thinking-start", id: "a", signature: "stale" },
      { type: "tool-call-start", id: "c", name: "old" },
      { type: "usage", costUsd: 1 },
      { type: "settle", stopReason: "length", responseId: "old", itemIds: ["old-item"] },
      { type: "retry", attempt: 1, code: "transport", delayMillis: 0 }
    ]
    let checked = 0
    for (const trace of prefixes(blocks)) {
      const events = trace.map(([event]) => event)
      // Map replacement preserves insertion order, independently of how the fold indexes parts.
      const snapshots = new Map(trace.map(([event, snapshot]) => [event.id, snapshot]))
      const { message, usage } = Events.settledMessage([...previous, ...events].values())
      const order = events.map((event) => event.id).join("")
      expect({ message, usage }, `interruption after [${order}]`).toEqual({
        message: { role: "assistant", content: [...snapshots.values()], stopReason: "aborted" },
        usage: {}
      })
      checked++
    }
    // Sum of multinomial counts over prefix lengths 0..3, 0..4, 0..3.
    expect(checked).toBe(13_299)
  })

  it("replays only the final attempt's continuation ids and bills its sparse usage reports", () => {
    const { message, usage } = Events.settledMessage([
      { type: "usage", costUsd: 0.25, cachedInputTokens: 9 },
      { type: "settle", stopReason: "length", responseId: "stale", itemIds: ["old"] },
      { type: "retry", attempt: 1, code: "transport", delayMillis: 50 },
      { type: "usage", inputTokens: 10, cachedInputTokens: 4, cacheWriteTokens: 2 },
      { type: "text-delta", id: "t", text: "answer" },
      { type: "settle", stopReason: "stop", responseId: "new", itemIds: ["r2", "r1"] },
      { type: "usage", inputTokens: undefined, cachedInputTokens: 0, outputTokens: 3 },
      { type: "settle", stopReason: "error", responseId: "duplicate", itemIds: [] }
    ])

    const encoded = Schema.encodeSync(AssistantMessage)(message)
    expect(encoded).toEqual({
      role: "assistant",
      content: [{ type: "text", text: "answer" }],
      stopReason: "stop",
      responseId: "new",
      itemIds: ["r2", "r1"]
    })
    expect(usage).toStrictEqual({ inputTokens: 10, cachedInputTokens: 0, cacheWriteTokens: 2, outputTokens: 3 })
    const table = { model: { input: 2, cacheRead: 1, cacheWrite: 5, output: 10 } }
    // Eight fresh inputs, two cache writes, three outputs and no charge carried over.
    expect(Pricing.cost(usage, "model", { table, at: 0 })).toEqual({ costUsd: 0.000056, costSource: "estimated" })
  })
})
