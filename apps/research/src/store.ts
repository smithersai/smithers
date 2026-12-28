import { Clock, Effect, Schema } from "effect"
import { SqlClient } from "effect/sql/SqlClient"
import { citations, type Decision, type Ground, type Outcome } from "./ledger.ts"
import type { QuoteCheck, QuoteStatus } from "./pages.ts"
import { fold } from "./quote.ts"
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
  // Every quote, with the last definite result of looking for it on its page. `turn` orders results across the campaign.
  yield* sql`CREATE TABLE IF NOT EXISTS research_quotes (
    finding INTEGER PRIMARY KEY, quote TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL,
    turn INTEGER NOT NULL, since INTEGER NOT NULL, checked INTEGER NOT NULL, tried INTEGER NOT NULL)`
  // One row per pass, including the passes that changed nothing.
  yield* sql`CREATE TABLE IF NOT EXISTS research_answers (
    id INTEGER PRIMARY KEY, run TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, outcome TEXT NOT NULL,
    text TEXT NOT NULL, because TEXT NOT NULL, reason TEXT NOT NULL, turn INTEGER NOT NULL,
    searched INTEGER NOT NULL, fresh INTEGER NOT NULL, reread INTEGER NOT NULL)`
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
      // A step that runs again plans again. Only the plan that is searched may count as asked.
      yield* sql`DELETE FROM research_briefs WHERE run=${run}`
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

const nextTurn = Effect.gen(function*() {
  const sql = yield* SqlClient
  const [row] = yield* sql<{ turn: number | null }>`SELECT MAX(turn) AS turn FROM research_quotes`
  return (row?.turn ?? 0) + 1
})

export const record = (
  run: string,
  lead: number,
  slot: number,
  report: Report | string,
  checks: readonly (QuoteCheck | undefined)[] = []
) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const now = yield* Clock.currentTimeMillis
    yield* sql.withTransaction(Effect.gen(function*() {
      const inserted = yield* sql`INSERT OR IGNORE INTO research_reports VALUES (
        ${run},${slot},${typeof report === "string" ? report : "ok"}) RETURNING slot`
      if (!inserted.length || typeof report === "string") return
      for (const [index, finding] of report.findings.entries()) {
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
        const check = checks[index]
        if (!finding.quote || !check) continue
        // A passage already located keeps its quote. A later sighting can supply one that was missing, or judge one that
        // could not be read before.
        yield* sql`INSERT INTO research_quotes
          SELECT id,${finding.quote},${check.status},${check.note},${yield* nextTurn},${now},${now},${now}
          FROM research_evidence WHERE subject=${normalize(finding.claim)} AND url=${url}
          ON CONFLICT(finding) DO UPDATE SET quote=excluded.quote,status=excluded.status,note=excluded.note,
            turn=excluded.turn,since=excluded.since,checked=excluded.checked,tried=excluded.tried
            WHERE research_quotes.status!='found' AND (excluded.status='found'
              OR (research_quotes.status='unread' AND excluded.status!='unread'))`
      }
    }))
  })

/**
 * Files the result of rereading a cited page. A page that could not be read changes nothing except the note: a failed
 * fetch must never look like a source that changed, or like one that was confirmed.
 */
export const reread = (finding: number, check: QuoteCheck) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const now = yield* Clock.currentTimeMillis
    if (check.status === "unread") {
      yield* sql`UPDATE research_quotes SET tried=${now},note=${check.note} WHERE finding=${finding}`
      return
    }
    yield* sql.withTransaction(Effect.gen(function*() {
      const turn = yield* nextTurn
      // A page that loses the passage and later disappears is one loss, not two.
      const found = check.status === "found" ? 1 : 0
      yield* sql`UPDATE research_quotes SET note=${check.note},checked=${now},tried=${now},
        turn=CASE WHEN (status='found')=${found} THEN turn ELSE ${turn} END,
        since=CASE WHEN (status='found')=${found} THEN since ELSE ${now} END,
        status=${check.status} WHERE finding=${finding}`
    }))
  })

export interface Entry {
  readonly id: number
  readonly run: string
  readonly at: number
  readonly outcome: Outcome
  readonly text: string
  readonly because: readonly number[]
  readonly reason: string
  readonly turn: number
  readonly searched: number
  readonly fresh: number
  readonly reread: number
}
const ids = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Int)))
const entry = (row: Omit<Entry, "because"> & { because: string }): Entry => ({ ...row, because: ids(row.because) })

export const history = (limit: number) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const rows = yield* sql<Omit<Entry, "because"> & { because: string }>`SELECT * FROM research_answers
      ORDER BY id DESC LIMIT ${limit}`
    return rows.map(entry)
  })

/** Two researchers often report one passage in different words, or at two addresses of one site. It is one source. */
const passage = ({ quote, url }: { readonly quote: string; readonly url: string }) =>
  `${new URL(url).hostname} ${fold(quote).replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`

/** The answer in force, and the evidence that arrived or was lost since it was last considered. */
export const standing = Effect.gen(function*() {
  const sql = yield* SqlClient
  const [last] = yield* history(1)
  const [made] = (yield* sql<Omit<Entry, "because"> & { because: string }>`SELECT * FROM research_answers
    WHERE outcome IN ('first','changed') ORDER BY id DESC LIMIT 1`).map(entry)
  const quotes = yield* sql<
    { finding: number; status: QuoteStatus; turn: number; since: number; url: string; quote: string }
  >`SELECT q.finding,q.status,q.turn,q.since,q.quote,e.url FROM research_quotes q JOIN research_evidence e ON e.id=q.finding
    ORDER BY q.finding`
  const cited = new Set(made ? citations(made.text) : [])
  const found = new Set(quotes.filter((row) => row.status === "found").map((row) => row.finding))
  const since = made?.turn ?? 0
  // A passage known when the answer was made is not news when another researcher finds it again.
  const known = new Set(quotes.filter((row) => row.turn <= since && row.status === "found").map(passage))
  const fresh = new Set<number>()
  for (const row of quotes) {
    if (row.status !== "found" || row.turn <= since || cited.has(row.finding) || known.has(passage(row))) continue
    known.add(passage(row))
    fresh.add(row.finding)
  }
  const lost = new Set([...cited].filter((id) => !found.has(id)))
  const considered = last?.turn ?? 0
  const unweighed = quotes.filter((row) => row.turn > considered)
  const arrived = unweighed.filter((row) => fresh.has(row.finding)).map((row) => row.finding)
  const departed = unweighed.filter((row) => lost.has(row.finding))
  const ground: Omit<Ground, "quotes" | "question"> = { found, fresh, lost, news: new Set([...arrived, ...departed.map((row) => row.finding)]) }
  return {
    current: made,
    cited,
    ground,
    turn: quotes.reduce((max, row) => Math.max(max, row.turn), 0),
    /** When the newest evidence nobody has weighed was found or lost. */
    latest: Math.max(0, ...unweighed.map((row) => row.since)),
    /** The turn up to which evidence has been weighed. */
    weighed: considered,
    /** Located passages nobody has weighed yet. */
    arrived,
    /** When the passages nobody has weighed the loss of disappeared. */
    departed: departed.map((row) => row.since)
  }
})

/** The pages the current answer rests on. */
export const citedQuotes = Effect.gen(function*() {
  const sql = yield* SqlClient
  const { cited } = yield* standing
  const rows = yield* sql<{ id: number; url: string; quote: string }>`SELECT e.id,e.url,q.quote
    FROM research_evidence e JOIN research_quotes q ON q.finding=e.id ORDER BY e.id`
  return rows.filter((row) => cited.has(row.id))
})

/** The strongest located evidence, plus every finding the decision depends on. */
export const grounds = (include: ReadonlySet<number>) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const rows = yield* sql<{ id: number; claim: string; url: string; quote: string; score: number }>`
      SELECT e.id,e.claim,e.url,q.quote,e.score FROM research_evidence e JOIN research_quotes q ON q.finding=e.id
      WHERE q.status='found' ORDER BY e.score DESC,e.id`
    const seen = new Set(rows.filter((row) => include.has(row.id)).map(passage))
    const best = rows.filter((row) => {
      if (include.has(row.id)) return true
      const repeated = seen.has(passage(row))
      seen.add(passage(row))
      return !repeated
    })
    return best.filter((row, index) => index < 40 || include.has(row.id))
  })

export const evidence = (wanted: readonly number[]) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const rows: { id: number; claim: string; url: string }[] = []
    for (const id of wanted) rows.push(...yield* sql<{ id: number; claim: string; url: string }>`
      SELECT id,claim,url FROM research_evidence WHERE id=${id}`)
    return rows
  })

export const answered = (run: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const [row] = yield* sql<{ outcome: Outcome }>`SELECT outcome FROM research_answers WHERE run=${run}`
    return row?.outcome
  })

export const conclude = (
  run: string,
  decision: Decision,
  reason: string,
  pass: { readonly turn: number; readonly searched: number; readonly fresh: number; readonly reread: number }
) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const now = yield* Clock.currentTimeMillis
    yield* sql`INSERT OR IGNORE INTO research_answers(run,at,outcome,text,because,reason,turn,searched,fresh,reread)
      VALUES (${run},${now},${decision.outcome},${decision.text},${JSON.stringify(decision.because)},${reason},
        ${pass.turn},${pass.searched},${pass.fresh},${pass.reread})`
  })

/** When a pass last tried to search the web for this question, as opposed to rereading its sources. */
export const lastSearch = Effect.gen(function*() {
  const sql = yield* SqlClient
  const [row] = yield* sql<{ at: number | null }>`SELECT MAX(at) AS at FROM research_answers
    WHERE searched>0 OR run IN (SELECT run FROM research_rounds)`
  return row?.at ?? undefined
})

export const saveLead = (lead: Lead) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    yield* sql`UPDATE research_leads SET state=${JSON.stringify(lead)} WHERE id=${lead.id}`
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
      { id: number; claim: string; url: string; evidence: string; score: number; fresh: number; quote: string }
    >`SELECT id,claim,url,evidence,score,(run=${run}) AS fresh,coalesce(q.status,'none') AS quote
      FROM research_evidence LEFT JOIN research_quotes q ON q.finding=id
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

export interface Source {
  readonly id: number
  readonly lead: number
  readonly claim: string
  readonly url: string
  readonly evidence: string
  readonly score: number
  readonly run: string
  readonly slot: number
  readonly sightings: number
  readonly quote: string | null
  /** The last definite result of looking for the quote. Null when the researcher supplied none. */
  readonly status: QuoteStatus | null
  readonly note: string | null
  readonly since: number | null
  readonly checked: number | null
  readonly tried: number | null
}

export const snapshot = (offset: number) =>
  Effect.gen(function*() {
    yield* initialize
    const sql = yield* SqlClient
    const { current, cited, ground } = yield* standing
    const answers = yield* history(200)
    const wanted = new Set([
      ...cited,
      ...answers.flatMap((row) => row.outcome === "held" ? [] : [...citations(row.text), ...row.because])
    ])
    const columns = sql`e.id,e.lead,e.claim,e.url,e.evidence,e.score,e.run,e.slot,
      (SELECT count(*) FROM research_sightings WHERE finding=e.id) AS sightings,
      q.quote,q.status,q.note,q.since,q.checked,q.tried
      FROM research_evidence e LEFT JOIN research_quotes q ON q.finding=e.id`
    const sources: Source[] = []
    for (const id of [...wanted].sort((a, b) => a - b)) sources.push(...yield* sql<Source>`SELECT ${columns} WHERE e.id=${id}`)
    const [totals] = yield* sql<{ findings: number; found: number; missing: number; unread: number; unquoted: number }>`
      SELECT count(*) AS findings,coalesce(sum(q.status='found'),0) AS found,
        coalesce(sum(q.status IN ('missing','gone')),0) AS missing,
        coalesce(sum(q.status='unread'),0) AS unread,coalesce(sum(q.status IS NULL),0) AS unquoted
      FROM research_evidence e LEFT JOIN research_quotes q ON q.finding=e.id`
    return {
      tree: (yield* readTree) ?? null,
      /** The answer in force, the findings it cites, and those whose passage has disappeared. */
      answer: current ? { text: current.text, at: current.at, cites: [...cited], lost: [...ground.lost] } : null,
      answers,
      /** Every finding an answer has cited, whatever page of `findings` it is on. */
      sources,
      totals: totals!,
      issues: yield* sql<{ run: string; outcome: string; total: number }>`SELECT run, outcome, count(*) AS total
      FROM research_reports
      WHERE outcome!='ok' AND run IN (SELECT run FROM research_rounds ORDER BY rowid DESC LIMIT 20)
      GROUP BY run, outcome ORDER BY run DESC, outcome`,
      rounds: yield* sql<
        {
          run: string
          lead: number
          round: number
          stage: string
          planned: number
          outcome: string | null
          received: number
          failed: number
        }
      >`SELECT r.*,
      (SELECT count(*) FROM research_reports s WHERE s.run=r.run) AS received,
      (SELECT count(*) FROM research_reports s WHERE s.run=r.run AND s.outcome!='ok') AS failed
      FROM research_rounds r ORDER BY r.rowid DESC LIMIT 20`,
      findings: yield* sql<Source>`SELECT ${columns} ORDER BY e.score DESC,e.id LIMIT 100 OFFSET ${offset}`
    }
  })
export type Snapshot = Effect.Success<ReturnType<typeof snapshot>> & { readonly active: boolean }
