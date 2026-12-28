import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { NodeRuntime } from "@smthrs/platform-node"
import { Effect, Layer, Schema } from "effect"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

// Dependency order. Docs are built and served by the mvp stack.
export const stacks = {
  cache: "packages/smithers/build/infra",
  mvp: "apps/mvp",
  sh: "apps/sh",
  vibelang: "apps/vibelang",
  bazel: "apps/bazel-site",
  factory: "apps/factory-site",
  flows: "apps/patterns-site",
  redirects: "apps/site/docs-redirect",
  ci: "apps/ci-site",
  bugs: "apps/bug-worker",
  observer: "apps/ci-site/ops"
} as const
export type Stack = keyof typeof stacks
export const order = Object.keys(stacks) as Array<Stack>
export type Job = { target: Stack | "npm"; sha: string; version: string }

export function affected(paths: Array<string>): Array<Stack> {
  const wanted = new Set<Stack>()
  for (const path of paths) {
    for (const name of order) if (path.startsWith(stacks[name] + "/")) wanted.add(name)
    if (/^(apps\/site\/|docs\/|\.smithers\/flows\/docs-sync\/)/.test(path)) wanted.add("mvp")
    if (path.startsWith("apps/site/docs/")) wanted.add("factory")
    if (path.startsWith("docs/")) wanted.add("ci")
    if (path.startsWith("apps/tui/") || path.startsWith(".smithers/flows/rollout/")) wanted.add("mvp")
    // Workspace libraries, build tooling and shared site infrastructure can affect every bundle.
    if (/^(packages\/|apps\/site\/infra\/|scripts\/|patches\/|\.npmrc$|package\.json$|pnpm-|tsconfig)/.test(path)) {
      return order
    }
  }
  return order.filter((name) => wanted.has(name))
}

const payload = { target: Schema.String, sha: Schema.String, version: Schema.String }
const Deliver = Action.make("main-delivery/apply", {
  implementationVersion: "main-delivery/v1",
  payload,
  success: Schema.String,
  error: Schema.String,
  nondeterministic: true
})
export const Delivery = Flow.make("main-delivery", {
  description: "Reconcile one production target at an immutable revision of main.",
  modelInvocable: false,
  effects: {
    reads: ["deployment/**"],
    writes: ["deployment/**"],
    mode: "expected",
    onConflict: "serialize",
    tier: "irreversible"
  },
  payload,
  success: Schema.String,
  error: Schema.String,
  body: Node.capture({ implementationVersion: "main-delivery/v1" }, (input) => Deliver.call(input))
})

/** `rejected`: production ran this revision, its checks failed, and the rollout tried to go back to the previous release. */
export type Outcome = "verified" | "pending" | "rejected"
export type Apply = (job: Job) => Promise<Outcome>
const run = (root: string, job: Job, attempt: number, apply: Apply) => {
  const implementation = Deliver.toLayer(
    (request) => {
      if (request.target !== job.target || request.sha !== job.sha || request.version !== job.version) {
        return Effect.fail("Mismatched delivery request")
      }
      return Effect.tryPromise({
        try: () => apply(job),
        catch: () => `Delivery failed for ${job.target} at ${job.sha}`
      })
    },
    { implementationVersion: "main-delivery/v1" }
  )
  const host = NodeRuntime.layerHost(
    { filename: join(root, "engine.db"), workspaceRoot: root, owner: { hostId: "main-delivery" }, signals: [] },
    Layer.mergeAll(implementation, Interpreter.layer(Delivery)).pipe(Layer.provideMerge(Action.layerImplementations))
  )
  const executionId = `${job.sha}-${job.target}-${attempt}`
  return Effect.runPromise(Effect.scoped(Delivery.execute(job, { executionId }).pipe(Effect.provide(host))))
}

// Separate from the engine database. A crash releases this process lock but leaves
// the cursor, pending work and attempt counters committed for the next tick.
export async function exclusive<A>(root: string, work: (db: DatabaseSync) => Promise<A>) {
  const lock = new DatabaseSync(join(root, "lock.db"))
  try {
    lock.exec("BEGIN IMMEDIATE")
    const db = new DatabaseSync(join(root, "delivery.db"))
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS cursor (id INTEGER PRIMARY KEY CHECK(id=1), sha TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS jobs (
          target TEXT NOT NULL, sha TEXT NOT NULL, version TEXT NOT NULL,
          attempts INTEGER DEFAULT 0, status TEXT DEFAULT 'queued', PRIMARY KEY(target,sha)
        );
      `)
      // A queue written before failures were counted has neither column.
      const columns = new Set(db.prepare("PRAGMA table_info(jobs)").all().map((column) => column.name))
      for (const name of ["failures", "retry_at"]) {
        if (!columns.has(name)) db.exec(`ALTER TABLE jobs ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`)
      }
      return await work(db)
    } finally {
      db.close()
    }
  } finally {
    lock.close()
  }
}

export function cursor(db: DatabaseSync) {
  return db.prepare("SELECT sha FROM cursor").get()?.sha as string | undefined
}

export function enqueue(db: DatabaseSync, tip: string, jobs: Array<Job>) {
  db.exec("BEGIN IMMEDIATE")
  try {
    for (const job of jobs) {
      // Coalesce desired deployments. The next attempt must reconcile the live
      // baseline (including interrupted publications) before any provider write.
      // Never coalesce immutable npm release cuts.
      if (job.target !== "npm") {
        db.prepare(
          "UPDATE jobs SET status='superseded' WHERE target=? AND status IN ('queued','failed','running','pending','rejected')"
        ).run(job.target)
      }
      db.prepare("INSERT INTO jobs(target,sha,version) VALUES(?,?,?)").run(job.target, job.sha, job.version)
    }
    db.prepare("INSERT OR REPLACE INTO cursor VALUES(1,?)").run(tip)
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

/** Puts a target's rejected or failing revision back in the queue: a person's decision, never the controller's. */
export function retry(db: DatabaseSync, target: string) {
  const { changes } = db.prepare(
    "UPDATE jobs SET status='queued',failures=0,retry_at=0 WHERE target=? AND status IN ('rejected','failed')"
  ).run(target)
  if (Number(changes) === 0) throw new Error("No rejected or failed delivery for that target")
}

// A minute after the first failure, then twice as long each time, up to a quarter of an hour.
const backoff = (failures: number) => Math.min(15, 2 ** (failures - 1)) * 60_000
// An hour of those waits outlasts a provider's outage. A revision still failing after it needs a person, not another deploy.
const maxFailures = 8

/**
 * One pass over the queue. A failure is retried after its backoff, and {@link maxFailures} in a row reject the
 * revision. A rejected revision is never applied again on its own: it would take production down once a pass. It waits
 * for a newer revision or for `retry`, and meanwhile holds back the targets that depend on it. Every pass reports a
 * revision that is held back, so the service stays failed while production lacks it.
 */
export async function drain(root: string, db: DatabaseSync, apply: Apply, now = Date.now()) {
  const results: Array<{ target: Job["target"]; sha: string; status: string }> = []
  const blocked = new Set<string>()
  const rows = db.prepare(`
    SELECT target,sha,version,status,failures,retry_at FROM jobs
    WHERE status IN ('queued','running','pending','failed','rejected') ORDER BY rowid
  `).all() as Array<Job & { status: string; failures: number; retry_at: number }>
  const priority = (job: Job) => job.target === "npm" ? order.length : order.indexOf(job.target)
  rows.sort((a, b) => priority(a) - priority(b))
  for (const { failures: counted, retry_at, status: was, ...job } of rows) {
    const { target, sha } = job
    // This process holds the only lock, so a job still `running` belongs to a controller that died applying it.
    const failures = counted + (was === "running" ? 1 : 0)
    if (
      blocked.has(target) || (target === "observer" && (blocked.has("bugs") || blocked.has("ci"))) ||
      (target === "redirects" && (blocked.has("mvp") || blocked.has("flows")))
    ) continue
    if (was === "rejected" || failures >= maxFailures || retry_at > now) {
      const status = failures >= maxFailures ? "rejected" : was
      if (status !== was) {
        db.prepare("UPDATE jobs SET status=?,failures=? WHERE target=? AND sha=?").run(status, failures, target, sha)
      }
      blocked.add(target)
      results.push({ target, sha, status })
      continue
    }
    const row = db.prepare(`
      UPDATE jobs SET attempts=attempts+1,status='running',failures=? WHERE target=? AND sha=? RETURNING attempts
    `).get(failures, target, sha)
    const outcome = await run(root, job, Number(row?.attempts), apply).catch(() => "failed")
    const failed = outcome === "failed" ? failures + 1 : 0
    const status = failed >= maxFailures ? "rejected" : outcome
    db.prepare("UPDATE jobs SET status=?,failures=?,retry_at=? WHERE target=? AND sha=?")
      .run(status, failed, failed === 0 ? 0 : now + backoff(failed), target, sha)
    if (status !== "verified") blocked.add(target)
    results.push({ target, sha, status })
  }
  return results
}
