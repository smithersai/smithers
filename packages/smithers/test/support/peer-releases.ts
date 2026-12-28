import assert from "node:assert/strict"
import type { DatabaseSync } from "node:sqlite"

// Read the owner from the immutable decision, not from the run after settlement.
// Retain orphan entries: a missing state row cannot prove observer cleanup.
export const releases = (db: DatabaseSync) =>
  db.prepare(`
    SELECT e.event_id, e.run_id, json_extract(r.state_json, '$.flowName') AS flow,
           json_extract(e.payload_json, '$.owner.pid') AS pid,
           json_extract(e.payload_json, '$.cause.kind') AS cause
    FROM flows_journal_events e LEFT JOIN flows_runs r ON r.run_id = e.run_id
    WHERE e.event_type = 'flows.engine.run-decision'
      AND json_extract(e.payload_json, '$.decision') = 'interrupt-released'
    ORDER BY e.run_id, e.seq
  `).all()

// The observer closes before the owner stalls. It may release its own
// discovery work, but cannot excuse a lost lease, defect or scenario release.
export const observerCleanup = (db: DatabaseSync, observerPid: number, runId: string, workerId: string) => {
  const before = releases(db)
  for (const row of before) {
    assert.ok(
      row.run_id !== runId && row.run_id !== workerId && row.pid === observerPid &&
        row.cause === "interrupted" && typeof row.flow === "string" &&
        (row.flow === "smithers/health/Discovery" || row.flow.startsWith("smithers/health/Discovery/")),
      `Unexpected release before owner stall: ${JSON.stringify(row)}`
    )
  }
  return before
}

// This fixture owns the database. Record committed releases in the writer's
// transaction so pruning a superseded discovery round cannot hide a new one.
export const watchReleases = (db: DatabaseSync, observerPid: number, runId: string, workerId: string) => {
  db.exec("BEGIN IMMEDIATE")
  try {
    const before = observerCleanup(db, observerPid, runId, workerId)
    db.exec("CREATE TABLE peer_test_releases (event_id TEXT, run_id TEXT)")
    for (const action of ["INSERT", "UPDATE"]) {
      db.exec(`
        CREATE TRIGGER peer_test_release_${action}
        AFTER ${action} ON flows_journal_events
        WHEN NEW.event_type = 'flows.engine.run-decision'
          AND json_extract(NEW.payload_json, '$.decision') = 'interrupt-released'
        BEGIN
          INSERT INTO peer_test_releases VALUES (NEW.event_id, NEW.run_id);
        END
      `)
    }
    db.exec("COMMIT")
    return before
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

export const assertNoNewReleases = (db: DatabaseSync, before: ReturnType<typeof releases>) => {
  db.exec("BEGIN")
  try {
    assert.deepEqual(db.prepare("SELECT * FROM peer_test_releases").all(), [])
    // Only allow an approved old receipt to disappear with its run. Check
    // surviving rows in the same snapshot, including orphan journal events.
    const exists = db.prepare("SELECT 1 FROM flows_runs WHERE run_id = ?")
    assert.deepEqual(releases(db), before.filter((row) => exists.get(row.run_id ?? null)))
  } finally {
    db.exec("ROLLBACK")
  }
}
