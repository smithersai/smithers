import { Effect, Schema } from "effect"
import { SqlClient } from "effect/sql/SqlClient"
import { canonicalUrl, Lead, lenses, normalize, rank, type Report, type Request, seed, type Tree } from "./tree.ts"

const decodeLead = Schema.decodeUnknownSync(Schema.fromJsonString(Lead))

/** These tables belong to one campaign, in the object's own database alongside the engine journal. */
export const initialize = Effect.gen(function*() {
  const sql = yield* SqlClient
  yield* sql`CREATE TABLE IF NOT EXISTS research_leads (
    id INTEGER PRIMARY KEY, updated INTEGER NOT NULL, state TEXT NOT NULL)`
  yield* sql`CREATE TABLE IF NOT EXISTS research_rounds (
    run TEXT PRIMARY KEY, lead INTEGER NOT NULL, round INTEGER NOT NULL, stage TEXT NOT NULL,
    planned INTEGER NOT NULL DEFAULT 0, outcome TEXT)`
  yield* sql`CREATE TABLE IF NOT EXISTS research_briefs (
    subject TEXT NOT NULL, run TEXT NOT NULL, lead INTEGER NOT NULL, brief TEXT NOT NULL,
    position INTEGER NOT NULL, PRIMARY KEY(subject,run))`
  yield* sql`CREATE TABLE IF NOT EXISTS research_reports (
    run TEXT NOT NULL, slot INTEGER NOT NULL, outcome TEXT NOT NULL, PRIMARY KEY(run,slot))`
  yield* sql`CREATE TABLE IF NOT EXISTS research_evidence (
    id INTEGER PRIMARY KEY, run TEXT NOT NULL, slot INTEGER NOT NULL, lead INTEGER NOT NULL,
    subject TEXT NOT NULL, claim TEXT NOT NULL, url TEXT NOT NULL, evidence TEXT NOT NULL,
    score INTEGER NOT NULL, UNIQUE(subject, url))`
  yield* sql`CREATE TABLE IF NOT EXISTS research_sightings (
    run TEXT NOT NULL, slot INTEGER NOT NULL, lead INTEGER NOT NULL, finding INTEGER NOT NULL,
    PRIMARY KEY(run,slot,finding))`
  yield* sql`CREATE INDEX IF NOT EXISTS research_seen ON research_sightings(lead, finding)`
  yield* sql`CREATE INDEX IF NOT EXISTS research_frequency ON research_sightings(finding)`
  yield* sql`CREATE INDEX IF NOT EXISTS research_rank ON research_evidence(score DESC, id)`
  yield* sql`CREATE INDEX IF NOT EXISTS research_lead ON research_evidence(lead, score DESC, id)`
})

export const readTree = Effect.gen(function*() {
  const sql = yield* SqlClient
  const rows = yield* sql<{ state: string; updated: number }>`SELECT state,updated FROM research_leads ORDER BY id`
  if (!rows.length) return undefined
  return {
    round: rows.reduce((max, row) => Math.max(row.updated, max), 0),
    leads: rows.map(({ state }) => decodeLead(state))
  } satisfies Tree
})

export const open = (input: Request) =>
  Effect.gen(function*() {
    yield* initialize
    const sql = yield* SqlClient
    yield* sql`INSERT OR IGNORE INTO research_leads VALUES (0,0,${JSON.stringify(seed(input.topic).leads[0])})`
    return (yield* readTree)!
  })

export const begin = (run: string, lead: number, round: number) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    yield* sql`INSERT OR IGNORE INTO research_rounds(run,lead,round,stage) VALUES (${run},${lead},${round},'planning')`
  })

/** An unanswered brief is still worth asking. Compare only against groups with at least one valid report. */
export const novel = (run: string, briefs: readonly string[]) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const unique = new Map<string, string>()
    for (const brief of briefs) {
      const subject = normalize(brief)
      if (unique.has(subject)) continue
      const seen = yield* sql`SELECT 1 FROM research_briefs b JOIN research_reports r ON r.run=b.run
      WHERE b.subject=${subject} AND b.run!=${run} AND r.outcome='ok'
        AND r.slot BETWEEN b.position AND b.position+${lenses.length - 1} LIMIT 1`
      if (!seen.length) unique.set(subject, brief)
    }
    return Array.from(unique.values())
  })

export const remember = (run: string, lead: number, briefs: readonly string[], planned: number) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    yield* sql.withTransaction(Effect.gen(function*() {
      for (const [index, brief] of briefs.entries()) {
        yield* sql`INSERT OR IGNORE INTO research_briefs VALUES
          (${normalize(brief)},${run},${lead},${brief},${index * lenses.length})`
      }
      yield* sql`UPDATE research_rounds SET planned=${planned},stage='researching' WHERE run=${run}`
    }))
  })

/** Reuse paid evidence after a terminal synthesis failure, including on a new cron occurrence. */
export const pending = (lead: number, round: number) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const [pass] = yield* sql<{ run: string; planned: number }>`SELECT run,planned FROM research_rounds a
    WHERE lead=${lead} AND round=${round} AND stage!='complete' AND planned>0
      AND (SELECT count(*) FROM research_reports WHERE run=a.run)=planned
      AND (SELECT count(*) FROM research_reports WHERE run=a.run AND outcome='ok')*10>=planned*7
    ORDER BY rowid DESC LIMIT 1`
    if (!pass) return undefined
    const rows = yield* sql<
      { brief: string }
    >`SELECT brief FROM research_briefs WHERE run=${pass.run} ORDER BY position`
    return { run: pass.run, maxResearchers: pass.planned, plan: { briefs: rows.map((row) => row.brief) } }
  })

export const setStage = (run: string, stage: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    yield* sql`UPDATE research_rounds SET stage=${stage} WHERE run=${run} AND stage!='complete'`
  })

export const record = (run: string, lead: number, slot: number, report: Report | string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    yield* sql.withTransaction(Effect.gen(function*() {
      const inserted = yield* sql`INSERT OR IGNORE INTO research_reports VALUES (
        ${run},${slot},${typeof report === "string" ? report : "ok"}) RETURNING slot`
      if (!inserted.length || typeof report === "string") return
      for (const finding of report.findings) {
        const url = canonicalUrl(finding.url)
        yield* sql`INSERT INTO research_evidence(run,slot,lead,subject,claim,url,evidence,score)
          VALUES (${run},${slot},${lead},${normalize(finding.claim)},${finding.claim},${url},
            ${finding.evidence},${rank(finding)})
          ON CONFLICT(subject,url) DO UPDATE SET score=excluded.score,evidence=excluded.evidence
            WHERE excluded.score > research_evidence.score`
        yield* sql`INSERT OR IGNORE INTO research_sightings
          SELECT ${run},${slot},${lead},id FROM research_evidence WHERE subject=${
          normalize(finding.claim)
        } AND url=${url}`
      }
    }))
  })

export const memory = (lead: number, run: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    return {
      priorBriefs: (yield* sql<{ brief: string }>`SELECT brief FROM research_briefs
      WHERE lead=${lead} AND run!=${run} AND EXISTS (
        SELECT 1 FROM research_reports r WHERE r.run=research_briefs.run AND outcome='ok'
          AND r.slot BETWEEN position AND position+${lenses.length - 1}) ORDER BY rowid DESC LIMIT 100`).map((row) =>
        row.brief
      ),
      best: yield* sql`SELECT id,claim,url,score FROM research_evidence
      WHERE id IN (SELECT finding FROM research_sightings WHERE lead=${lead} AND run!=${run})
      ORDER BY score DESC,id LIMIT 20`,
      recent: yield* sql`SELECT claim,url FROM research_evidence
      WHERE id IN (SELECT finding FROM research_sightings WHERE lead=${lead} AND run!=${run})
      ORDER BY id DESC LIMIT 12`,
      project: yield* sql`SELECT id,claim,score FROM research_evidence
      WHERE lead!=${lead} ORDER BY score DESC,id LIMIT 10`
    }
  })

export const checkReferences = (summary: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const [row] = yield* sql<{ latest: number | null }>`SELECT MAX(id) AS latest FROM research_evidence`
    // Evidence IDs are consecutive and immutable. An upsert never consumes a new ID.
    return summary.replace(/\[(\d+)\]/gu, (citation, key: string) =>
      Number(key) > 0 && Number(key) <= (row?.latest ?? 0) ? citation : "").trim()
  })

export const results = (run: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const findings = yield* sql<
      { id: number; claim: string; url: string; evidence: string; score: number; fresh: number }
    >`SELECT id,claim,url,evidence,score,(run=${run}) AS fresh FROM research_evidence
      WHERE id IN (SELECT finding FROM research_sightings WHERE run=${run}) ORDER BY score DESC,id`
    const errors = yield* sql<{ outcome: string }>`SELECT outcome FROM research_reports
    WHERE run=${run} AND outcome!='ok' ORDER BY slot`
    return { findings, added: findings.filter((row) => row.fresh).length, errors }
  })

export const completed = (run: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const [row] = yield* sql<{ outcome: string }>`SELECT outcome FROM research_rounds
    WHERE run=${run} AND stage='complete'`
    return row?.outcome
  })

export const commit = (run: string, tree: Tree, outcome: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    return yield* sql.withTransaction(Effect.gen(function*() {
      if (yield* completed(run)) return true
      const [head] = yield* sql<{ latest: number }>`SELECT MAX(updated) AS latest FROM research_leads`
      if (head?.latest !== tree.round - 1) return false
      for (const lead of tree.leads) {
        if (lead.last !== tree.round) continue
        yield* sql`INSERT OR REPLACE INTO research_leads VALUES (${lead.id},${tree.round},${JSON.stringify(lead)})`
      }
      yield* sql`UPDATE research_rounds SET stage='complete',outcome=${outcome} WHERE run=${run}`
      return true
    }))
  })

export const snapshot = (offset: number) =>
  Effect.gen(function*() {
    yield* initialize
    const sql = yield* SqlClient
    return {
      tree: (yield* readTree) ?? null,
      issues: yield* sql`SELECT run, outcome, count(*) AS total FROM research_reports
      WHERE outcome!='ok' AND run IN (SELECT run FROM research_rounds ORDER BY rowid DESC LIMIT 20)
      GROUP BY run, outcome ORDER BY run DESC, outcome`,
      rounds: yield* sql`SELECT r.*,
      (SELECT count(*) FROM research_reports s WHERE s.run=r.run) AS received,
      (SELECT count(*) FROM research_reports s WHERE s.run=r.run AND s.outcome!='ok') AS failed
      FROM research_rounds r ORDER BY r.rowid DESC LIMIT 20`,
      findings: yield* sql`SELECT id,lead,claim,url,evidence,score,run,slot,
      (SELECT count(*) FROM research_sightings WHERE finding=e.id) AS sightings
      FROM research_evidence e ORDER BY score DESC,id LIMIT 100 OFFSET ${offset}`
    }
  })
