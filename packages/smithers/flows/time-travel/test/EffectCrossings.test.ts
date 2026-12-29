/**
 * `EffectBoundary.crossings` answers an operator's question: which effects did
 * this run begin, and what does the journal prove about each one. It must
 * never call an effect settled that the records do not settle.
 */
import { describe, expect, it } from "@effect/vitest"
import { EventTypes } from "@smthrs/engine-store/EventTypes"
import type * as JournalEvent from "@smthrs/journal/JournalEvent"
import * as Effect from "effect/Effect"
import * as fc from "fast-check"
import * as EffectBoundary from "../src/EffectBoundary.ts"

type Status = EffectBoundary.EffectStatus

const entry = (seq: number, eventType: string, payload: unknown): JournalEvent.Entry =>
  ({
    runId: "run",
    seq,
    eventId: `e${seq}`,
    sourceId: "s",
    sourceSeq: seq,
    emittedAtMs: seq * 1_000,
    eventType,
    payload,
    meta: {}
  }) as unknown as JournalEvent.Entry

const boundary = (seq: number, id: string, status: Status, over: Record<string, unknown> = {}) =>
  entry(seq, EffectBoundary.eventType, {
    version: 1,
    effect: {
      id,
      kind: "mail.send",
      tier: "irreversible",
      status,
      runId: "run",
      lineageId: "run/root",
      attempt: 1,
      ...over
    }
  })
const resumed = (seq: number) => entry(seq, EventTypes.runDecision, { decision: "resumed" })

const crossings = (entries: ReadonlyArray<JournalEvent.Entry>) => Effect.runSync(EffectBoundary.crossings(entries))

describe("EffectBoundary.crossings", () => {
  it("separates a recorded success, a recorded unknown and a crossing nobody closed", () => {
    const found = crossings([
      boundary(1, "a", "intended", { idempotencyKey: "order-1" }),
      boundary(2, "a", "succeeded", { idempotencyKey: "order-1", output: "sent" }),
      boundary(3, "b", "intended"),
      boundary(4, "b", "unknown"),
      boundary(5, "c", "intended")
    ])
    expect(found.map(({ id, outcome }) => [id, outcome])).toEqual([["a", "ran"], ["b", "unknown"], ["c", "open"]])
    expect(found[0]).toEqual({
      id: "a",
      kind: "mail.send",
      tier: "irreversible",
      runId: "run",
      attempt: 1,
      idempotencyKey: "order-1",
      outcome: "ran",
      startedSeq: 1,
      startedAtMs: 1_000,
      endedSeq: 2,
      endedAtMs: 2_000,
      repeated: false
    })
    expect(found[2]).not.toHaveProperty("endedSeq")
  })

  it("reads the history a keyed action leaves when its host stops and it runs again", () => {
    const entries = [
      boundary(1, "a", "intended"),
      boundary(2, "a", "unknown"),
      resumed(3),
      boundary(4, "a", "succeeded")
    ]
    // A rewind refuses this history, which is why an operator's list needs its own reading.
    expect(Effect.runSync(Effect.flip(EffectBoundary.fromEntries(entries)))).toMatchObject({ code: "invalid" })
    expect(crossings(entries)).toMatchObject([{ outcome: "ran", repeated: true }])
  })

  it("marks an effect repeated only when a new drive began while it was unsettled", () => {
    const killed = [boundary(1, "a", "intended"), resumed(2), boundary(3, "a", "succeeded")]
    expect(crossings(killed)).toMatchObject([{ outcome: "ran", repeated: true }])
    const before = [resumed(1), boundary(2, "a", "intended"), boundary(3, "a", "succeeded"), resumed(4)]
    expect(crossings(before)).toMatchObject([{ outcome: "ran", repeated: false }])
  })

  it("links an unknown attempt to the later one that ran under the same key, and to no other", () => {
    const pair = (key: string | undefined, kind = "mail.send") => {
      const over = { kind, ...(key === undefined ? {} : { idempotencyKey: key }) }
      return crossings([
        boundary(1, "a", "intended", { idempotencyKey: "k" }),
        boundary(2, "a", "unknown", { idempotencyKey: "k" }),
        boundary(3, "b", "intended", over),
        boundary(4, "b", "succeeded", over)
      ])[0]!
    }
    expect(pair("k")).toMatchObject({ outcome: "unknown", ranLaterAs: "b" })
    expect(pair("other")).not.toHaveProperty("ranLaterAs")
    expect(pair(undefined)).not.toHaveProperty("ranLaterAs")
    expect(pair("k", "card.charge")).not.toHaveProperty("ranLaterAs")
  })

  it("leaves out the engine's own child spawns and fails on a corrupt record", () => {
    expect(crossings([boundary(1, "child", "succeeded", { kind: EventTypes.childSpawnKind })])).toEqual([])
    const corrupt = [entry(1, EffectBoundary.eventType, { version: 1, effect: { id: "a" } })]
    expect(Effect.runSync(Effect.flip(EffectBoundary.crossings(corrupt)))).toMatchObject({ code: "invalid" })
  })

  it("reads a crossing that names no attempt, and a decision with no payload starts no new drive", () => {
    // A journal stores JSON, where a record without an attempt has no such key.
    const unnumbered = (seq: number, status: Status) => {
      const { payload, ...rest } = boundary(seq, "a", status, { attempt: undefined })
      return { ...rest, payload: JSON.parse(JSON.stringify(payload)) } as JournalEvent.Entry
    }
    const found = crossings([
      unnumbered(1, "intended"),
      entry(2, EventTypes.runDecision, null),
      unnumbered(3, "succeeded")
    ])
    expect(found).toMatchObject([{ id: "a", outcome: "ran", repeated: false }])
    expect(found[0]).not.toHaveProperty("attempt")
  })

  it("never reports an effect as ran without its success record, in any order or duplication", () => {
    const history = fc.array(
      fc.record({
        id: fc.constantFrom("a", "b", "c"),
        status: fc.constantFrom<Status>("intended", "succeeded", "unknown")
      }),
      { maxLength: 12 }
    )
    fc.assert(fc.property(history, fc.integer(), (steps, seed) => {
      const entries = steps.map(({ id, status }, index) => boundary(index + 1, id, status))
      const found = crossings(entries)
      expect(new Set(found.map(({ id }) => id))).toEqual(new Set(steps.map(({ id }) => id)))
      for (const crossing of found) {
        const own = steps.filter(({ id }) => id === crossing.id).map(({ status }) => status)
        expect(crossing.outcome).toBe(own.includes("succeeded") ? "ran" : own.includes("unknown") ? "unknown" : "open")
      }
      const shuffled = [...entries, ...entries].sort((left, right) =>
        ((left.seq * 7919 + seed) % 13) - ((right.seq * 7919 + seed) % 13)
      )
      expect(crossings(shuffled).map(({ id, outcome }) => [id, outcome])).toEqual(
        found.map(({ id, outcome }) => [id, outcome])
      )
    }))
  })
})
