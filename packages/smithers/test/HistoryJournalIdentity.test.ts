/** Production admission schema plus real SQLite counterexamples, not a journal
 * service double. Durable writer/consensus coverage needs canonical dependencies. */
import { Schema } from "effect"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import * as Event from "@smthrs/journal/JournalEvent"

const input = (runId: string, sourceId = "producer", eventType = "observed") => ({
  runId,
  sourceId,
  eventType,
  sourceSeq: 0,
  payload: { value: "é😀" }
})

// 674dfc6eecca2d22b14617ae2d35d1be1cd1081e: NUL must fail at admission,
// rather than masquerading as a failed sink after SQLite length validation.
// 7b125be79ef64038b49fea4e169066c3d2f935df: bounded identifiers/sequences.
describe("historical journal identity persistence boundaries", () => {
  it("demonstrates SQLite surrogate aliasing and rejects every isolated surrogate before persistence", () => {
    const db = new DatabaseSync(":memory:")
    try {
      db.exec("CREATE TABLE identities (id TEXT)")
      const insert = db.prepare("INSERT INTO identities VALUES (?)")
      insert.run("run-\ud800")
      insert.run("run-\ud801")
      expect(db.prepare("SELECT COUNT(DISTINCT id) AS n FROM identities").get()?.n).toBe(1)
      // Exhaustive malformed code-unit family, with both prefix/suffix positions.
      const accepted = Schema.is(Event.Input)
      for (let unit = 0xd800; unit <= 0xdfff; unit++) {
        const malformed = String.fromCharCode(unit)
        for (const id of ["run-" + malformed, malformed + "-run"]) {
          expect(accepted(input(id)), `run code unit ${unit}`).toBe(false)
          expect(accepted(input("run", id)), `source code unit ${unit}`).toBe(false)
          expect(accepted(input("run", "producer", id)), `type code unit ${unit}`).toBe(false)
        }
      }
    } finally {
      db.close()
    }
  })

  it("keeps accepted surrogate pairs distinct on actual SQLite round trip", () => {
    const db = new DatabaseSync(":memory:")
    try {
      db.exec("CREATE TABLE identities (id TEXT PRIMARY KEY)")
      const ids = ["run-😀", "run-😁", "é", "e\u0301", "x".repeat(1024), "😀".repeat(512)]
      for (const id of ids) {
        const decoded = Schema.decodeUnknownSync(Event.Input)(input(id))
        db.prepare("INSERT INTO identities VALUES (?)").run(decoded.runId)
      }
      expect(db.prepare("SELECT id FROM identities ORDER BY rowid").all().map((row) => row.id)).toEqual(ids)
      expect(Schema.is(Event.RunId)("x".repeat(1025))).toBe(false)
      expect(Schema.is(Event.RunId)("😀".repeat(513))).toBe(false)
    } finally {
      db.close()
    }
  })

  it.each(["", "\0leading", "middle\0nul", "trailing\0"])("refuses SQLite-incompatible identifier %j", (id) => {
    const db = new DatabaseSync(":memory:")
    try {
      const row = db.prepare("SELECT length(?) AS n").get(id)
      expect(row?.n).toBe(id.indexOf("\0") < 0 ? id.length : id.indexOf("\0"))
      expect(Schema.is(Event.Input)(input(id))).toBe(false)
      expect(Schema.is(Event.Input)(input("run", id))).toBe(false)
      expect(Schema.is(Event.Input)(input("run", "producer", id))).toBe(false)
    } finally {
      db.close()
    }
  })

  it("keeps the durable sequence allocatable and rejects unsafe coordinates", () => {
    for (const sequence of [0, 1, Number.MAX_SAFE_INTEGER - 1]) {
      expect(Schema.decodeUnknownSync(Event.Seq)(sequence)).toBe(sequence)
    }
    for (const sequence of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
      expect(Schema.is(Event.Seq)(sequence)).toBe(false)
    }
    // The historical bad boundary has no distinct successor after allocation.
    expect(Number.MAX_SAFE_INTEGER + 1).toBe(Number.MAX_SAFE_INTEGER + 2)
  })
})
