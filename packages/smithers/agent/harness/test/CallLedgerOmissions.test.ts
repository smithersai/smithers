import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import * as CallLedger from "../src/CallLedger.ts"
import * as Cell from "../src/Cell.ts"

const calls = (count: number): ReadonlyArray<CallLedger.Settlement> =>
  Array.from({ length: count }, () => ({ flow: "read", input: {}, ok: true, value: null }))

const heading = (ledger: CallLedger.Ledger, since: number): string | undefined =>
  CallLedger.render(ledger, since)?.split("\n")[0]

describe("CallLedger incremental omissions", () => {
  const ledger = CallLedger.remember(CallLedger.remember([], calls(10)), calls(54))

  it("counts calls that aged out since the last list", () => {
    expect(heading(ledger, 10)).toContain("(30 of 64), oldest first; the 24 oldest since that list are not listed.")
  })

  it("reports no omission when every call since the last list is held", () => {
    expect(heading(ledger, 34)).toContain("(30 of 64), oldest first. You have")
  })
})

describe("CallLedger call settled without a value", () => {
  for (const mutates of [false, true]) {
    it(`records null when mutates is ${mutates}`, () => {
      const call = { flow: "x", input: {}, ok: true, mutates }
      const missing = CallLedger.entry(1, { ...call, value: undefined as never })

      expect(missing.digest).toBe("null")
      expect(missing.bytes).toBe(4)
      expect(missing).toEqual(CallLedger.entry(1, { ...call, value: null }))
    })
  }
})

describe("legacy filing transitions", () => {
  it("refuses a transition carrying the removed state field", () => {
    const error = Effect.runSync(
      Effect.flip(Cell.decodeTransition({ _tag: "continue", state: {} }))
    )

    expect(error.code).toBe("engine_failed")
  })
})
