import { describe, expect, it } from "vitest"
import {
  checkEpochs,
  checkFields,
  checkGenerationTraces,
  checkJson,
  checkPerformance,
  checkRetention
} from "./formal/run-history/check.mjs"

describe("historical #4438 production differentials", () => {
  it("matches native compact and terminal-safe formatted JSON on 500 seeded trees", () => {
    expect(checkJson()).toBe(500)
  })
  it("matches byte and count bounded suffixes across seed 4438 and queue compaction", async () => {
    expect(await checkRetention()).toBe(101)
  })
  it("recovers duplicate-sequence UTF-8 fields through escaped paged pointers", async () => {
    expect(await checkFields()).toBe(129)
  })
  it("rejects stale rewind generations and admits current settlement evidence", async () => {
    expect(await checkEpochs()).toBe(20)
  })
  it("matches 100 seeded single-execution generation traces with monotone gaps", async () => {
    expect(await checkGenerationTraces()).toBe(100)
  })
  it("projects more than 16 MiB into a verified bounded result", async () => {
    expect((await checkPerformance()).originalBytes).toBeGreaterThan(16 * 1024 * 1024)
  })
})
