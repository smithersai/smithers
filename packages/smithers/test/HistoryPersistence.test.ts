/** Native SQLite transport replay into production projections. This does not
 * stand in for SqlJournal transaction/compaction or CLI integration coverage. */
import type { ControlSchema } from "@smthrs/control"
import { Effect, Stream } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import * as History from "../src/cli/RunHistory.ts"

type PersistedEvent = ControlSchema.ControlEvent & { readonly runId: string }

const runId = "persisted-history"
const engine = (sequence: number, generation: number, node: string): PersistedEvent => ({
  runId,
  sequence,
  occurredAt: sequence,
  kind: "control.engine.event",
  payload: {
    executionId: runId,
    generation,
    eventType: "flows.engine.node-scheduled",
    payload: { kind: "ActionCall", nodeId: node, action: node }
  }
})

// A test-owned persisted event transport. The algorithm under test is History,
// not these SQL statements. Closing/reopening removes all in-process evidence.
const persist = (path: string, values: ReadonlyArray<PersistedEvent>) => {
  const db = new DatabaseSync(path)
  try {
    db.exec("CREATE TABLE events (run_id TEXT, seq INTEGER, event_json TEXT, PRIMARY KEY (run_id, seq))")
    const insert = db.prepare("INSERT INTO events VALUES (?, ?, ?)")
    db.exec("BEGIN")
    for (const value of values) {
      insert.run(value.runId, value.sequence, JSON.stringify(value))
      const other = { ...value, runId: "other-run", payload: { secret: "foreign" } }
      insert.run(other.runId, other.sequence, JSON.stringify(other))
    }
    db.exec("COMMIT")
    db.exec("BEGIN")
    insert.run(runId, 999999, JSON.stringify(engine(999999, 99, "uncommitted")))
    db.exec("ROLLBACK")
  } finally {
    db.close()
  }
}

function* pages(db: DatabaseSync, pageSize: number): Generator<ControlSchema.ControlEvent> {
  let after = -1
  const select = db.prepare("SELECT seq, event_json FROM events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?")
  while (true) {
    const rows = select.all(runId, after, pageSize)
    for (const row of rows) {
      // JSON was generated solely from typed test-owned events above.
      yield JSON.parse(String(row.event_json)) as ControlSchema.ControlEvent
      after = Number(row.seq)
    }
    if (rows.length < pageSize) return
  }
}

const fixture = (): Array<PersistedEvent> => [
  ...Array.from({ length: 2500 }, (_, sequence) => ({
    runId,
    sequence,
    occurredAt: sequence,
    kind: "example.state",
    payload: { state: { text: "é😀\ud800\n/~".repeat(sequence % 17), round: sequence } }
  })),
  engine(2500, 0, "old"),
  {
    runId,
    sequence: 2501,
    occurredAt: 2501,
    kind: "control.engine.projection-gap",
    payload: { executionId: runId, generation: 1, reason: "rewound" }
  },
  engine(2502, 0, "stale")
]

// #4438: retained windows must not decide activity or UTF-8 field receipts.
// Historical revision 900e6bbf20c15092e980fbc8e30bc6488d66be72.
describe("persisted #4438 history transport", () => {
  it.each([1, 17, 256, 1000])("reopens and replays every row with page size %i", async (pageSize) => {
    const directory = mkdtempSync(join(tmpdir(), "history-persistence-"))
    const path = join(directory, "history.db")
    const values = fixture()
    try {
      persist(path, values)
      const db = new DatabaseSync(path)
      try {
        const limits = { maxEvents: 7, maxBytes: 3000, maxEventBytes: 500 }
        const replay = () => Stream.fromIterable(pages(db, pageSize))
        const result = await Effect.runPromise(History.read(replay(), runId, limits))
        const direct = await Effect.runPromise(History.read(Stream.fromIterable(values), runId, limits))
        expect(result).toEqual(direct)
        expect(result.history).toMatchObject({ events: 2503, currentNodeUnavailable: true })
        expect(result.history?.currentNode).toBeUndefined()
        expect(result.events.length).toBeLessThanOrEqual(7)
        // A latest-scheduled-wins reader would incorrectly resurrect the stale schedule.
        expect(result.events.at(-1)?.payload).toMatchObject({ payload: { nodeId: "stale" } })
        expect(db.prepare("SELECT COUNT(*) AS n FROM events").get()?.n).toBe(5006)
        expect(db.prepare("SELECT COUNT(*) AS n FROM events WHERE seq = 999999").get()?.n).toBe(0)
        const text = (values[2498]!.payload as { state: { text: string } }).state.text
        const field = await Effect.runPromise(History.field(replay(), "/events/2498/payload/state/text", 10000))
        expect(field).toMatchObject({ value: text, bytes: Buffer.byteLength(JSON.stringify(text)) })
        const fresh = engine(2503, 1, "fresh")
        db.prepare("INSERT INTO events VALUES (?, ?, ?)").run(runId, fresh.sequence, JSON.stringify(fresh))
        const recovered = await Effect.runPromise(History.read(replay(), runId, limits))
        expect(recovered.history?.currentNode).toBe("fresh")
      } finally {
        db.close()
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
