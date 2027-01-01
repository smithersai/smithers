import { Schema } from "effect"
import { expect, it } from "vitest"
import { Entry, Input, RunId, SourceId } from "../src/JournalEvent.ts"

it("accepts exactly the bounded, NUL-free identifiers that survive a UTF-8 round trip", () => {
  const run = Schema.is(RunId)
  const source = Schema.is(SourceId)
  const input = Schema.is(Input.fields.eventType)
  const entry = Schema.is(Entry.fields.eventType)
  const encoder = new TextEncoder()
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
  const nul = String.fromCharCode(0)
  const units = [nul, "x", "\uD800", "\uDBFF", "\uDC00", "\uDFFF", "\uFFFD"]

  // Four units cover adjacent pairs and broken pairs on either side of a valid pair.
  // Padding tests the same suffixes below, at and above the 1,024-code-unit limit.
  const prefix = "x".repeat(1022)
  const check = (suffix: string): void => {
    for (const value of [suffix, prefix + suffix]) {
      const valid = value.length > 0 && value.length <= 1024 && !value.includes(nul) &&
        decoder.decode(encoder.encode(value)) === value
      expect([run(value), source(value), input(value), entry(value)], JSON.stringify(value))
        .toEqual([valid, valid, valid, valid])
    }
    if (suffix.length < 4) {
      for (const unit of units) check(suffix + unit)
    }
  }
  check("")
})
