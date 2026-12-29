/** What a person reads from `runs effects`, for the reports a real run is slow to produce. */
import { describe, expect, it } from "vitest"
import * as Effects from "../src/history/Effects.ts"

const item = (over: Partial<Effects.Item> = {}): Effects.Item => ({
  id: "run-1:step:1",
  action: "Send",
  outcome: "ran",
  tier: "irreversible",
  executionId: "run-1",
  keyed: false,
  startedAt: "2026-01-02T03:04:05.678Z",
  repeated: false,
  rewound: false,
  ...over
})
const report = (over: Partial<Effects.Report> = {}): Effects.Report => ({
  runId: "run-1",
  status: "completed",
  verdict: "settled",
  counts: { ran: 1, unknown: 0, running: 0, waiting: 0 },
  effects: [item()],
  sealedSteps: { started: 0, unfinished: 0 },
  compacted: [],
  ...over
})

describe("Effects.render", () => {
  it("claims every effect is accounted for only when each one is", () => {
    expect(Effects.render(report())).toContain("Every recorded effect is accounted for.")
    const interrupted = Effects.render(report({ effects: [item({ outcome: "unknown", tier: "compensable" })] }))
    expect(interrupted).not.toContain("accounted for")
    expect(interrupted).toContain("a change to workspace files was interrupted")
    expect(Effects.render(report({ effects: [] }))).toContain("recorded no effect outside Smithers")
  })

  it("warns about a duplicate when an effect started more than once", () => {
    for (const over of [{ repeated: true }, { outcome: "unknown", ranLaterAs: "run-1:step:2" }] as const) {
      const text = Effects.render(report({ effects: [item({ keyed: true, ...over })] }))
      expect(text).toContain("1 effect started more than once")
      expect(text).not.toContain("accounted for")
    }
  })

  it("says history is missing once, whatever the verdict", () => {
    for (const verdict of ["active", "unknown", "partial", "settled"] as const) {
      const text = Effects.render(report({ verdict, compacted: ["run-1"] }))
      expect(text.split("Older history was compacted"), verdict).toHaveLength(2)
    }
  })

  it("lists what needs a check first, with a full date, and never hides how many it left out", () => {
    const many = Array.from({ length: 45 }, (_, index) => item({ id: `e${index}`, action: `Step${index}` }))
    const text = Effects.render(report({
      verdict: "unknown",
      effects: [...many, item({ action: "Charge", outcome: "unknown", next: "Check the destination." })]
    }))
    expect(text.indexOf("Charge")).toBeLessThan(text.indexOf("Step0"))
    expect(text).toContain("2026-01-02 03:04:05 UTC")
    expect(text).toContain("6 more; use --json")
  })

  it("marks an effect a rewind passed, and names the run a fork came from", () => {
    const text = Effects.render(report({ effects: [item({ rewound: true, repeated: true })], forkedFrom: "run-0" }))
    expect(text).toContain("started more than once · before a rewind")
    expect(text).toContain("smthrs runs effects run-0")
  })

  it("prints a control character in an action name as text", () => {
    expect(Effects.render(report({ effects: [item({ action: "Se\u001b[31mnd" })] }))).not.toContain("\u001b")
  })
})
