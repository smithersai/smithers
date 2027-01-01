/**
 * The transactional authority over one line's internal managed ref.
 *
 * It is its own lock (never the saved-history file lock or the co-build
 * lease): an acquisition validates `(expected oid, fence, generation,
 * incident, epoch)` against a strictly increasing fence and a monotone
 * generation, and holds a 30 s lease renewed as the owner works; an expired
 * lease revokes authority. A replacement replays survivors in a private
 * worktree, writes a durable intent with its `old -> new` map, then moves the
 * refs in one atomic `git update-ref --stdin` transaction: pin the old tip
 * under a private recovery ref kept at least 30 days, move the managed ref
 * from exactly that old tip, move the companion intent ref, and move the
 * companion generation ref from exactly the value captured when the lease was
 * granted. Every fast-forward advance moves the generation ref in its own
 * transaction the same way, so a writer whose view is stale (a lease granted
 * before another publication, or an advance racing a replacement) is refused
 * by Git itself, after every SQLite check. Only `refs/smithers/` refs of the private
 * repository are ever written: never a checkout's `HEAD` or a remote branch.
 * An applied intent answers with its recorded receipt and is never applied
 * twice; after a crash, the companion ref says whether the transaction landed.
 *
 * Every grant, renewal, release and intent status write is one `BEGIN IMMEDIATE`
 * transaction whose SQL predicates name the lineage, owner, lock id and fence,
 * so two writers sharing the store can never both take a fence, hijack a live
 * lease, or overwrite the other's settled intent.
 *
 * @since 1.0.0
 */

import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import type { DatabaseSync } from "node:sqlite"
import type { Commit, Lock } from "../chain/index.ts"
import { canonicalDigest, canonicalJson } from "../chain/index.ts"
import { type LockIntent, ManagedRefsError, type ManagedRefsShape, type Replacement } from "../ports/index.ts"
import {
  commitInfo,
  firstParents,
  type GitError,
  isAncestor,
  patchOf,
  readBlob,
  readRef,
  replay,
  type ReplayEntry,
  transaction,
  writeBlob
} from "./Git.ts"

/**
 * How long a lease lasts without renewal.
 *
 * @category constants
 * @since 1.0.0
 */
export const LEASE_MS = 30_000

/**
 * How often a working owner renews its lease.
 *
 * @category constants
 * @since 1.0.0
 */
export const RENEW_MS = 10_000

/**
 * How long a recovery ref is kept at least.
 *
 * @category constants
 * @since 1.0.0
 */
export const RECOVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const SCHEMA = `
CREATE TABLE IF NOT EXISTS l1_ref_authority (lineage TEXT PRIMARY KEY, last_fence INTEGER NOT NULL,
  generation INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS l1_ref_lease (lineage TEXT PRIMARY KEY, lock TEXT NOT NULL, lock_id TEXT NOT NULL,
  owner TEXT NOT NULL, fence INTEGER NOT NULL, intent TEXT NOT NULL, expires INTEGER NOT NULL, generation TEXT);
CREATE TABLE IF NOT EXISTS l1_ref_intent (lineage TEXT NOT NULL, intent TEXT NOT NULL, fence INTEGER NOT NULL,
  old TEXT NOT NULL, new TEXT NOT NULL, replacement TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL,
  PRIMARY KEY (lineage, intent));
`

/**
 * One line's managed, recovery and companion intent refs.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const refsOf = (lineage: string) => ({
  managed: `refs/smithers/managed/${lineage}`,
  intent: `refs/smithers/intent/${lineage}`,
  generation: `refs/smithers/gen/${lineage}`,
  recovery: (fence: number) => `refs/smithers/recovery/${lineage}/${fence}`
})

/**
 * What the authority needs: its store, the private repository, the line, the owner and a scratch directory.
 *
 * @category models
 * @since 1.0.0
 */
export interface RefAuthorityOptions {
  readonly db: DatabaseSync
  readonly gitDir: string
  readonly lineage: string
  readonly owner: string
  readonly scratch: string
  /** The accepted line order of a commit the line holds. */
  readonly orderOf: (oid: string) => number | undefined
}

/**
 * The managed-ref port plus the host operations around it.
 *
 * @category models
 * @since 1.0.0
 */
export interface RefAuthority extends ManagedRefsShape {
  /** Extend a live lease by {@link LEASE_MS}. */
  readonly renew: (lock: Lock) => Effect.Effect<void, ManagedRefsError>
  /** Fast-forward the managed ref from `expected` to `next`; refused while a lease is live. */
  readonly advance: (expected: string | null, next: string) => Effect.Effect<void, ManagedRefsError>
  /** Settle every written intent from the companion ref: applied when it landed, aborted otherwise. */
  readonly recover: () => Effect.Effect<ReadonlyArray<string>, ManagedRefsError>
  /** Delete recovery refs older than {@link RECOVERY_RETENTION_MS}; answer the refs deleted. */
  readonly prune: () => Effect.Effect<ReadonlyArray<string>, ManagedRefsError>
  /** Every commit an applied replacement replayed, by the oid it was replayed as: its source commit. */
  readonly replayed: () => ReadonlyMap<string, string>
}

interface LeaseRow {
  readonly lock: string
  readonly lock_id: string
  readonly owner: string
  readonly fence: number
  readonly intent: string
  readonly expires: number
  /** The companion generation ref's value when the lease was granted; empty when the ref did not exist. */
  readonly generation: string | null
}

interface IntentRow {
  readonly intent: string
  readonly fence: number
  readonly replacement: string
  readonly status: string
  readonly created: number
}

// The publication count a companion generation blob records; a blob another writer wrote in another shape counts 0,
// and its value still fences the transaction that replaces it.
const countOf = (text: string): number => {
  try {
    const n = (JSON.parse(text) as { readonly n?: unknown }).n
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0
  } catch {
    return 0
  }
}

/**
 * The authority over one line's managed ref.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const makeRefAuthority = (options: RefAuthorityOptions): RefAuthority => {
  const { db, gitDir, lineage } = options
  db.exec(SCHEMA)
  // A store made before leases captured the companion generation gains the column; its live lease captured none.
  const columns = db.prepare("PRAGMA table_info(l1_ref_lease)").all() as unknown as ReadonlyArray<{
    readonly name: string
  }>
  if (!columns.some((column) => column.name === "generation")) {
    db.exec("ALTER TABLE l1_ref_lease ADD COLUMN generation TEXT")
  }
  const refs = refsOf(lineage)
  const refused = (reason: ManagedRefsError["reason"], intent: string) => new ManagedRefsError({ reason, intent })
  const gitFailed = (intent: string) => (_: GitError) => refused("unavailable", intent)

  // One serialized read-check-write against every other writer of the store.
  const atomically = <A>(body: () => A): A => {
    db.exec("BEGIN IMMEDIATE")
    try {
      const result = body()
      db.exec("COMMIT")
      return result
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }

  const authority = () =>
    (db.prepare("SELECT last_fence, generation FROM l1_ref_authority WHERE lineage = ?").get(lineage) as
      | { readonly last_fence: number; readonly generation: number }
      | undefined) ?? { last_fence: 0, generation: 0 }
  const lease = () =>
    db.prepare("SELECT lock, lock_id, owner, fence, intent, expires, generation FROM l1_ref_lease WHERE lineage = ?")
      .get(lineage) as
        | LeaseRow
        | undefined
  const intentRow = (intent: string) =>
    db.prepare("SELECT intent, fence, replacement, status, created FROM l1_ref_intent WHERE lineage = ? AND intent = ?")
      .get(lineage, intent) as IntentRow | undefined
  // Settle a written intent of `fence`; an intent another writer already settled is never overwritten.
  const setStatus = (intent: string, fence: number, status: string) =>
    db.prepare(
      "UPDATE l1_ref_intent SET status = ? WHERE lineage = ? AND intent = ? AND fence = ? AND status = 'written'"
    ).run(status, lineage, intent, fence)

  // The live lease held under `lock`, or why there is none: its id, owner, fence and lease token must all be the grant's.
  const held = (lock: Lock, now: number): ManagedRefsError["reason"] | null => {
    const row = lease()
    if (authority().last_fence > lock.fence) return "stale_fence"
    if (
      row === undefined || row.lock_id !== lock.id || row.owner !== lock.owner || row.fence !== lock.fence ||
      (JSON.parse(row.lock) as Lock).lease !== lock.lease
    ) {
      return "stale_fence"
    }
    return row.expires <= now ? "lease_expired" : null
  }

  // The transaction line moving the companion generation ref from `captured` (absent when `null`) to a new value.
  const nextGeneration = (captured: string | null, publisher: string, tip: string) =>
    Effect.gen(function*() {
      const previous = captured === null ? 0 : countOf(yield* readBlob(gitDir, captured))
      const blob = yield* writeBlob(gitDir, canonicalJson({ lineage, n: previous + 1, publisher, tip }))
      return captured === null
        ? `create ${refs.generation} ${blob}`
        : `update ${refs.generation} ${blob} ${captured}`
    })

  const acquire = (intent: LockIntent) =>
    Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      const head = yield* Effect.mapError(readRef(gitDir, refs.managed), gitFailed(intent.intent))
      // Captured before the grant: a publication after this read moves the ref, so this lease's writes are refused.
      const generation = yield* Effect.mapError(readRef(gitDir, refs.generation), gitFailed(intent.intent))
      const lock: Lock = {
        id: canonicalDigest(["lock", lineage, intent.intent, intent.fence]),
        owner: options.owner,
        fence: intent.fence,
        expected: intent.expected,
        epoch: intent.epoch,
        baseProof: null,
        generation: intent.generation,
        lease: canonicalDigest(["lease", lineage, options.owner, intent.fence, now]),
        incident: intent.incident
      }
      // The check and both writes are one transaction: of two racing owners, exactly one takes the fence.
      const reason = atomically((): ManagedRefsError["reason"] | null => {
        const current = authority()
        const row = lease()
        const live = row !== undefined && row.expires > now
        // The same owner's same intent asking again for the fence it was granted (its grant was lost) is granted it
        // again; another owner never takes over a lease, live or not, under the fence it holds.
        const regrant = row !== undefined && row.intent === intent.intent && row.owner === options.owner &&
          row.fence === intent.fence && current.last_fence === intent.fence
        if (live && !regrant) return "conflict"
        if (!regrant && intent.fence !== current.last_fence + 1) return "stale_fence"
        if (intent.generation < current.generation) return "stale_fence"
        if (head !== intent.expected) return "expected_mismatch"
        const moved = db.prepare(
          "INSERT INTO l1_ref_authority VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET last_fence = excluded.last_fence, " +
            "generation = excluded.generation WHERE l1_ref_authority.last_fence <= excluded.last_fence"
        ).run(lineage, intent.fence, intent.generation)
        if (Number(moved.changes) !== 1) return "stale_fence"
        db.prepare(
          "INSERT INTO l1_ref_lease (lineage, lock, lock_id, owner, fence, intent, expires, generation) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET lock = excluded.lock, " +
            "lock_id = excluded.lock_id, owner = excluded.owner, fence = excluded.fence, intent = excluded.intent, " +
            "expires = excluded.expires, generation = excluded.generation"
        ).run(lineage, canonicalJson(lock), lock.id, lock.owner, lock.fence, intent.intent, now + LEASE_MS, generation)
        return null
      })
      if (reason !== null) return yield* refused(reason, intent.intent)
      return lock
    })

  const renew = (lock: Lock) =>
    Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      const reason = atomically(() => {
        const found = held(lock, now)
        if (found !== null) return found
        db.prepare(
          "UPDATE l1_ref_lease SET expires = ? WHERE lineage = ? AND lock_id = ? AND owner = ? AND fence = ?"
        ).run(now + LEASE_MS, lineage, lock.id, lock.owner, lock.fence)
        return null
      })
      if (reason !== null) return yield* refused(reason, lock.id)
    })

  const survivorsOf = (map: ReadonlyArray<ReplayEntry>, intent: string) =>
    Effect.gen(function*() {
      const survivors: Array<Commit> = []
      for (const { source: old, target: next } of map) {
        const order = options.orderOf(old)
        if (order === undefined) return yield* refused("unavailable", intent)
        const info = yield* Effect.mapError(commitInfo(gitDir, next), gitFailed(intent))
        const patch = yield* Effect.mapError(patchOf(gitDir, next), gitFailed(intent))
        survivors.push({ oid: next, tree: info.tree, parents: [...info.parents], order, diff: canonicalDigest(patch) })
      }
      return survivors
    })

  // Settle a written intent from the companion ref: it landed when the companion names it.
  const settle = (row: IntentRow) =>
    Effect.gen(function*() {
      const companion = yield* Effect.mapError(readRef(gitDir, refs.intent), gitFailed(row.intent))
      const named = companion === null
        ? null
        : (JSON.parse(yield* Effect.mapError(readBlob(gitDir, companion), gitFailed(row.intent))) as {
          readonly intent: string
          readonly fence: number
        })
      const landed = named !== null && named.intent === row.intent && named.fence === row.fence
      atomically(() => setStatus(row.intent, row.fence, landed ? "applied" : "aborted"))
      return landed
    })

  const replace = (lock: Lock, intent: string, dropped: ReadonlyArray<string>) =>
    Effect.gen(function*() {
      const recorded = intentRow(intent)
      if (recorded?.status === "written") yield* settle(recorded)
      const settled = intentRow(intent)
      if (settled?.status === "applied") return JSON.parse(settled.replacement) as Replacement
      const reason = held(lock, yield* Clock.currentTimeMillis)
      if (reason !== null) return yield* refused(reason, intent)
      const head = yield* Effect.mapError(readRef(gitDir, refs.managed), gitFailed(intent))
      if (head === null || head !== lock.expected) return yield* refused("expected_mismatch", intent)
      const spine = yield* Effect.mapError(firstParents(gitDir, null, head), gitFailed(intent))
      const drop = new Set(dropped)
      const first = spine.findIndex((oid) => drop.has(oid))
      if (dropped.some((oid) => !spine.includes(oid)) || first === 0) return yield* refused("conflict", intent)
      const base = first < 0 ? head : spine[first - 1]!
      const rest = first < 0 ? [] : spine.slice(first + 1).filter((oid) => !drop.has(oid))
      const replayed = yield* Effect.mapError(replay(gitDir, base, rest, options.scratch), gitFailed(intent))
      if (replayed.tag === "conflict") return yield* refused("conflict", intent)
      const survivors = yield* survivorsOf(replayed.map, intent)
      // The replay took time: a lease that lapsed meanwhile writes nothing.
      const still = held(lock, yield* Clock.currentTimeMillis)
      if (still !== null) return yield* refused(still, intent)
      const recoveryRef = refs.recovery(lock.fence)
      const receipt = canonicalDigest(["replaced", lineage, intent, lock.fence, head, replayed.tip, replayed.map])
      const replacement: Replacement = {
        receipt,
        survivors,
        dropped: [...dropped],
        recoveryRef,
        replay: [...replayed.map]
      }
      const created = yield* Clock.currentTimeMillis
      // The intent is written under the lease it was checked against; an applied intent is never rewritten.
      const unwritten = atomically((): ManagedRefsError["reason"] | null => {
        const lapsed = held(lock, created)
        if (lapsed !== null) return lapsed
        const wrote = db.prepare(
          "INSERT INTO l1_ref_intent VALUES (?, ?, ?, ?, ?, ?, 'written', ?) ON CONFLICT DO UPDATE SET " +
            "fence = excluded.fence, old = excluded.old, new = excluded.new, replacement = excluded.replacement, " +
            "status = 'written', created = excluded.created WHERE l1_ref_intent.status <> 'applied'"
        ).run(lineage, intent, lock.fence, head, replayed.tip, canonicalJson(replacement), created)
        return Number(wrote.changes) === 1 ? null : "conflict"
      })
      if (unwritten !== null) return yield* refused(unwritten, intent)
      const note = canonicalJson({ lineage, intent, fence: lock.fence, generation: lock.generation, old: head })
      const blob = yield* Effect.mapError(writeBlob(gitDir, note), gitFailed(intent))
      const companion = yield* Effect.mapError(readRef(gitDir, refs.intent), gitFailed(intent))
      const captured = lease()?.generation ?? null
      const generation = yield* Effect.mapError(nextGeneration(captured, lock.owner, replayed.tip), gitFailed(intent))
      // Every update names its old value, and the generation's is the one captured at the grant: the transaction
      // verifies the old tip and that nobody published since the lease was granted, as it moves them all at once.
      const moved = yield* Effect.result(transaction(gitDir, [
        `create ${recoveryRef} ${head}`,
        `update ${refs.managed} ${replayed.tip} ${head}`,
        companion === null ? `create ${refs.intent} ${blob}` : `update ${refs.intent} ${blob} ${companion}`,
        generation
      ]))
      if (moved._tag === "Failure") {
        atomically(() => setStatus(intent, lock.fence, "aborted"))
        const now = yield* Effect.mapError(readRef(gitDir, refs.generation), gitFailed(intent))
        return yield* refused(now === captured ? "expected_mismatch" : "stale_fence", intent)
      }
      atomically(() => setStatus(intent, lock.fence, "applied"))
      return replacement
    })

  const release = (lock: Lock) =>
    Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      const reason = atomically(() => {
        const found = held(lock, now)
        if (found === "stale_fence") return found
        db.prepare("DELETE FROM l1_ref_lease WHERE lineage = ? AND lock_id = ? AND owner = ? AND fence = ?").run(
          lineage,
          lock.id,
          lock.owner,
          lock.fence
        )
        return null
      })
      if (reason !== null) return yield* refused(reason, lock.id)
    })

  const advance = (expected: string | null, next: string) =>
    Effect.gen(function*() {
      // Captured before the lease check: a lease granted after it captures the same value, so whichever of the two
      // publishes second is refused by Git.
      const captured = yield* Effect.mapError(readRef(gitDir, refs.generation), gitFailed(next))
      const now = yield* Clock.currentTimeMillis
      const row = lease()
      if (row !== undefined && row.expires > now) return yield* refused("conflict", next)
      const line = expected === null ? `create ${refs.managed} ${next}` : `update ${refs.managed} ${next} ${expected}`
      // A fast-forward only: `expected` must be an ancestor of `next`. A diverged sibling or an unrelated history is
      // refused, so an advance never drops a commit the managed ref holds.
      const fastForward = expected === null ||
        (yield* Effect.mapError(isAncestor(gitDir, expected, next), gitFailed(next)))
      if (!fastForward) return yield* refused("expected_mismatch", next)
      const generation = yield* Effect.mapError(nextGeneration(captured, options.owner, next), gitFailed(next))
      const moved = yield* Effect.result(transaction(gitDir, [line, generation]))
      if (moved._tag === "Failure") return yield* refused("expected_mismatch", next)
    })

  const written = () =>
    db.prepare(
      "SELECT intent, fence, replacement, status, created FROM l1_ref_intent WHERE lineage = ? AND status = ?"
    ).all(lineage, "written") as unknown as ReadonlyArray<IntentRow>

  const recover = () =>
    Effect.gen(function*() {
      const applied: Array<string> = []
      for (const row of written()) if (yield* settle(row)) applied.push(row.intent)
      return applied
    })

  const prune = () =>
    Effect.gen(function*() {
      const now = yield* Clock.currentTimeMillis
      const old = db.prepare(
        "SELECT intent, fence, replacement, status, created FROM l1_ref_intent WHERE lineage = ? AND status = ? " +
          "AND created < ?"
      ).all(lineage, "applied", now - RECOVERY_RETENTION_MS) as unknown as ReadonlyArray<IntentRow>
      const deleted: Array<string> = []
      for (const row of old) {
        const ref = refs.recovery(row.fence)
        const pinned = yield* Effect.mapError(readRef(gitDir, ref), gitFailed(row.intent))
        if (pinned !== null) {
          yield* Effect.mapError(transaction(gitDir, [`delete ${ref} ${pinned}`]), gitFailed(row.intent))
          deleted.push(ref)
        }
        atomically(() =>
          db.prepare("UPDATE l1_ref_intent SET status = 'pruned' WHERE lineage = ? AND intent = ? AND status = ?")
            .run(lineage, row.intent, "applied")
        )
      }
      return deleted
    })

  const replayed = () => {
    const rows = db.prepare(
      "SELECT replacement FROM l1_ref_intent WHERE lineage = ? AND status IN ('applied', 'pruned')"
    ).all(lineage) as unknown as ReadonlyArray<{ readonly replacement: string }>
    const sources = new Map<string, string>()
    for (const row of rows) {
      // A replacement recorded before its replay map was kept maps nothing.
      for (const entry of (JSON.parse(row.replacement) as Partial<Replacement>).replay ?? []) {
        sources.set(entry.target, entry.source)
      }
    }
    return sources
  }

  return { acquire, replace, release, renew, advance, recover, prune, replayed }
}
