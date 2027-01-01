/**
 * The Layer 2 database schema. Every table lives in the `l2_` namespace and its own migration, apart from Layer 1's
 * `l1_` tables; Layer 1 never reads or joins these. The statements are portable SQL that SQLite and Postgres both
 * accept.
 *
 * @since 1.0.0
 */

/**
 * The Layer 2 table names.
 *
 * @category schema
 * @since 1.0.0
 */
export const L2_TABLES = [
  "l2_factory_line",
  "l2_factory_request",
  "l2_factory_event",
  "l2_factory_budget",
  "l2_factory_settlement",
  "l2_factory_ultra",
  "l2_factory_audit",
  "l2_factory_silence"
] as const

/**
 * The name of the Layer 2 migration.
 *
 * @category schema
 * @since 1.0.0
 */
export const L2_MIGRATION = "l2_0001_factory"

/**
 * The statements that create the Layer 2 tables, in dependency order.
 *
 * @category schema
 * @since 1.0.0
 */
export const L2_DDL: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS l2_factory_line (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL,
  hint TEXT,
  attached_at BIGINT NOT NULL,
  detached_at BIGINT,
  PRIMARY KEY (repo, line)
)`,
  `CREATE TABLE IF NOT EXISTS l2_factory_request (
  principal TEXT NOT NULL,
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  body_digest TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (principal, repo, line, idempotency_key),
  FOREIGN KEY (repo, line) REFERENCES l2_factory_line (repo, line)
)`,
  // An operation id is unique within its line, so no line's request can write over another's. An index rather than
  // a table constraint, so a table created before it gains it too.
  `CREATE UNIQUE INDEX IF NOT EXISTS l2_factory_request_operation ON l2_factory_request (repo, line, operation_id)`,
  `CREATE TABLE IF NOT EXISTS l2_factory_event (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  seq BIGINT NOT NULL,
  type TEXT NOT NULL,
  body TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (repo, line, seq),
  FOREIGN KEY (repo, line) REFERENCES l2_factory_line (repo, line)
)`,
  `CREATE TABLE IF NOT EXISTS l2_factory_budget (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  version BIGINT NOT NULL,
  ledger TEXT NOT NULL,
  PRIMARY KEY (repo, line),
  FOREIGN KEY (repo, line) REFERENCES l2_factory_line (repo, line)
)`,
  `CREATE TABLE IF NOT EXISTS l2_factory_settlement (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  state TEXT NOT NULL,
  actual TEXT,
  target TEXT,
  disputed TEXT,
  observed_at BIGINT,
  PRIMARY KEY (repo, line),
  FOREIGN KEY (repo, line) REFERENCES l2_factory_line (repo, line)
)`,
  `CREATE TABLE IF NOT EXISTS l2_factory_ultra (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  group_id TEXT NOT NULL,
  review_key TEXT NOT NULL,
  tip TEXT NOT NULL,
  members TEXT NOT NULL,
  intent_dispatched BOOLEAN NOT NULL DEFAULT FALSE,
  at BIGINT NOT NULL,
  PRIMARY KEY (repo, line, group_id),
  FOREIGN KEY (repo, line) REFERENCES l2_factory_line (repo, line)
)`,
  `CREATE TABLE IF NOT EXISTS l2_factory_audit (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  audit_key TEXT NOT NULL,
  due_time BIGINT NOT NULL,
  cadence_gen INTEGER NOT NULL,
  subject_oid TEXT NOT NULL,
  subject_proof TEXT NOT NULL,
  result TEXT,
  PRIMARY KEY (repo, line, audit_key),
  UNIQUE (repo, line, due_time, cadence_gen),
  FOREIGN KEY (repo, line) REFERENCES l2_factory_line (repo, line)
)`,
  `CREATE TABLE IF NOT EXISTS l2_factory_silence (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  silence_id TEXT NOT NULL,
  silenced_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL,
  expires_at BIGINT,
  suppressed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  PRIMARY KEY (repo, line, silence_id),
  FOREIGN KEY (repo, line) REFERENCES l2_factory_line (repo, line)
)`
]
