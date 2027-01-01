import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { git, readRef, transaction } from "../../src/adapters/Git.ts"
import { LEASE_MS, makeRefAuthority, RECOVERY_RETENTION_MS, refsOf, RENEW_MS } from "../../src/adapters/RefAuthority.ts"
import type { LockIntent } from "../../src/ports/index.ts"
import { gitIn, repository, store, temp } from "../execution/host.ts"

const lineage = "line-1"
const refs = refsOf(lineage)

const setup = (count = 5, fileOf?: (i: number) => string) =>
  Effect.gen(function*() {
    const root = temp("fence")
    const repo = Path.join(root, "repo")
    const real = repository(repo, count, fileOf)
    const gitDir = Path.join(repo, ".git")
    const db = store(Path.join(root, "state"))
    const orders = new Map(real.map((commit) => [commit.oid, commit.order]))
    const owner = (name: string, orderOf: (oid: string) => number | undefined = (oid) => orders.get(oid)) =>
      makeRefAuthority({
        db: db.db,
        gitDir,
        lineage,
        owner: name,
        scratch: Path.join(root, `scratch-${name}`),
        orderOf
      })
    const a = owner("a")
    let previous: string | null = null
    for (const commit of real) {
      yield* a.advance(previous, commit.oid)
      previous = commit.oid
    }
    const head = () => gitIn(gitDir, "--git-dir", gitDir, "rev-parse", refs.managed)
    const branch = gitIn(repo, "rev-parse", "refs/heads/main")
    const userHead = gitIn(repo, "symbolic-ref", "HEAD")
    return { root, repo, real, gitDir, db, owner, a, head, branch, userHead }
  })

const intentOf = (name: string, expected: string, fence: number, generation = fence): LockIntent => ({
  intent: name,
  expected,
  fence,
  generation,
  incident: "incident-1",
  epoch: 0
})

describe("the transactional ref authority (P19)", () => {
  it.effect("interleaves two owners, expires a paused writer and refuses every stale or ABA write", () =>
    Effect.gen(function*() {
      const { a, branch, db, gitDir, head, owner, real, repo, userHead } = yield* setup()
      const b = owner("b")
      const tip = real[4]!.oid
      const lockA = yield* a.acquire(intentOf("ia", tip, 1))
      expect(lockA).toMatchObject({ owner: "a", fence: 1, expected: tip, generation: 1, incident: "incident-1" })
      expect((yield* Effect.flip(b.acquire(intentOf("ib", tip, 1)))).reason).toBe("conflict")
      expect((yield* Effect.flip(b.acquire(intentOf("ib", tip, 2)))).reason).toBe("conflict")
      expect((yield* Effect.flip(a.advance(tip, tip))).reason).toBe("conflict")
      // A pauses past its lease; expiry revokes its authority before it writes anything.
      yield* TestClock.adjust(LEASE_MS + 1)
      expect((yield* Effect.flip(a.replace(lockA, "ia", [real[2]!.oid]))).reason).toBe("lease_expired")
      expect((yield* Effect.flip(b.acquire(intentOf("ib", tip, 3)))).reason).toBe("stale_fence")
      expect((yield* Effect.flip(b.acquire(intentOf("ib", tip, 2, 0)))).reason).toBe("stale_fence")
      expect((yield* Effect.flip(b.acquire(intentOf("ib", real[3]!.oid, 2)))).reason).toBe("expected_mismatch")
      const lockB = yield* b.acquire(intentOf("ib", tip, 2))
      // Someone moves the managed ref A -> B -> A: the tip returns, the fence does not.
      yield* transaction(gitDir, [`update ${refs.managed} ${real[3]!.oid} ${tip}`])
      yield* transaction(gitDir, [`update ${refs.managed} ${tip} ${real[3]!.oid}`])
      expect(head()).toBe(tip)
      expect((yield* Effect.flip(a.replace(lockA, "ia", [real[2]!.oid]))).reason).toBe("stale_fence")
      expect((yield* Effect.flip(a.renew(lockA))).reason).toBe("stale_fence")
      expect((yield* Effect.flip(a.release(lockA))).reason).toBe("stale_fence")
      expect(head()).toBe(tip)
      // B renews as it works and keeps its authority past the first lease.
      yield* TestClock.adjust(LEASE_MS - RENEW_MS)
      yield* b.renew(lockB)
      yield* TestClock.adjust(LEASE_MS - RENEW_MS)
      const replaced = yield* b.replace(lockB, "ib", [real[2]!.oid])
      expect(replaced.dropped).toEqual([real[2]!.oid])
      expect(replaced.survivors.map((c) => c.order)).toEqual([3, 4])
      expect(replaced.survivors[0]!.parents).toEqual([real[1]!.oid])
      expect(replaced.recoveryRef).toBe(refs.recovery(2))
      const rebuilt = head()
      expect(rebuilt).toBe(replaced.survivors[1]!.oid)
      expect(yield* readRef(gitDir, refs.recovery(2))).toBe(tip)
      expect(JSON.parse(gitIn(repo, "cat-file", "blob", refs.intent))).toMatchObject({
        intent: "ib",
        fence: 2,
        old: tip
      })
      // Reopening never replays an applied replacement.
      expect(yield* owner("b").replace(lockB, "ib", [real[2]!.oid])).toEqual(replaced)
      expect(head()).toBe(rebuilt)
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM l1_ref_intent WHERE status = 'applied'").get()).toEqual({ n: 1 })
      yield* b.release(lockB)
      expect((yield* Effect.flip(b.renew(lockB))).reason).toBe("stale_fence")
      // The user's branch and HEAD never move.
      expect(gitIn(repo, "rev-parse", "refs/heads/main")).toBe(branch)
      expect(gitIn(repo, "symbolic-ref", "HEAD")).toBe(userHead)
    }))

  it.effect("refuses a publication whose companion generation moved since the grant, moving no ref", () =>
    Effect.gen(function*() {
      const { a, db, gitDir, head, real } = yield* setup()
      const tip = real[4]!.oid
      // Every fast-forward moved the companion generation in the same transaction as the managed ref.
      const generationOf = () =>
        JSON.parse(gitIn(gitDir, "--git-dir", gitDir, "cat-file", "blob", refs.generation)) as {
          readonly n: number
          readonly tip: string
        }
      expect(generationOf()).toMatchObject({ n: 5, tip })
      const lock = yield* a.acquire(intentOf("ig", tip, 1))
      // A forged lease token under the right id, owner and fence holds nothing.
      expect((yield* Effect.flip(a.renew({ ...lock, lease: "0".repeat(64) }))).reason).toBe("stale_fence")
      // Another writer publishes after the grant, past every SQLite check of this lease.
      const captured = yield* readRef(gitDir, refs.generation)
      const rival = yield* git(["hash-object", "-w", "--stdin"], { gitDir, input: "rival" })
      yield* transaction(gitDir, [`update ${refs.generation} ${rival} ${captured}`])
      expect((yield* Effect.flip(a.replace(lock, "ig", [real[2]!.oid]))).reason).toBe("stale_fence")
      // Git refused the whole transaction: the managed ref, the recovery ref and the rival's generation are untouched.
      expect(head()).toBe(tip)
      expect(yield* readRef(gitDir, refs.recovery(1))).toBeNull()
      expect(yield* readRef(gitDir, refs.generation)).toBe(rival)
      expect(db.db.prepare("SELECT status FROM l1_ref_intent WHERE intent = 'ig'").get()).toEqual({ status: "aborted" })
      // A lease granted after the rival's publication captures it, and publishes over it.
      yield* a.release(lock)
      const next = yield* a.acquire(intentOf("ih", tip, 2))
      const replaced = yield* a.replace(next, "ih", [real[2]!.oid])
      expect(head()).toBe(replaced.survivors[1]!.oid)
      expect(generationOf()).toMatchObject({ n: 1, tip: head() })
    }))

  it.effect("re-grants a lost grant to the same intent and settles intents after a crash from the companion ref", () =>
    Effect.gen(function*() {
      const { a, db, head, owner, real } = yield* setup()
      const tip = real[4]!.oid
      const first = yield* a.acquire(intentOf("i1", tip, 1))
      const again = yield* owner("a").acquire(intentOf("i1", tip, 1))
      expect(again.id).toBe(first.id)
      const applied = yield* a.replace(again, "i1", [real[3]!.oid])
      // A crash between the transaction and its bookkeeping: the companion ref names the intent, so it landed.
      db.db.prepare("UPDATE l1_ref_intent SET status = 'written'").run()
      expect(yield* a.recover()).toEqual(["i1"])
      expect(yield* a.replace(again, "i1", [real[3]!.oid])).toEqual(applied)
      db.db.prepare("UPDATE l1_ref_intent SET status = 'written'").run()
      expect(yield* a.replace(again, "i1", [real[3]!.oid])).toEqual(applied)
      // A crash before the transaction: nothing names the intent, so it is aborted and the ref is where it was.
      db.db.prepare("INSERT INTO l1_ref_intent VALUES (?, 'ghost', 7, 'x', 'y', '{}', 'written', 0)").run(lineage)
      expect(yield* a.recover()).toEqual([])
      expect(db.db.prepare("SELECT status FROM l1_ref_intent WHERE intent = 'ghost'").get()).toEqual({
        status: "aborted"
      })
      expect(head()).toBe(applied.survivors[0]!.oid)
    }))

  it.effect("keeps recovery refs at least 30 days", () =>
    Effect.gen(function*() {
      const { a, gitDir, real } = yield* setup()
      const lock = yield* a.acquire(intentOf("i1", real[4]!.oid, 1))
      yield* a.replace(lock, "i1", [real[4]!.oid])
      yield* a.release(lock)
      yield* TestClock.adjust(RECOVERY_RETENTION_MS - 1000)
      expect(yield* a.prune()).toEqual([])
      yield* TestClock.adjust(2000)
      expect(yield* a.prune()).toEqual([refs.recovery(1)])
      expect(yield* readRef(gitDir, refs.recovery(1))).toBe(null)
      expect(yield* a.prune()).toEqual([])
    }))

  it.effect("refuses replacements it cannot make whole", () =>
    Effect.gen(function*() {
      const { a, gitDir, head, owner, real } = yield* setup(4, (i) => i >= 2 ? "f2.txt" : `f${i}.txt`)
      const tip = real[3]!.oid
      const lock = yield* a.acquire(intentOf("i1", tip, 1))
      expect((yield* Effect.flip(a.replace(lock, "i1", ["f".repeat(40)]))).reason).toBe("conflict")
      expect((yield* Effect.flip(a.replace(lock, "i1", [real[0]!.oid]))).reason).toBe("conflict")
      expect((yield* Effect.flip(a.replace(lock, "i1", [real[2]!.oid]))).reason).toBe("conflict")
      expect((yield* Effect.flip(owner("a", () => undefined).replace(lock, "i1", [real[1]!.oid]))).reason).toBe(
        "unavailable"
      )
      expect(head()).toBe(tip)
      const none = yield* a.replace(lock, "i2", [])
      expect([none.survivors, head()]).toEqual([[], tip])
      yield* transaction(gitDir, [`update ${refs.managed} ${real[2]!.oid} ${tip}`])
      expect((yield* Effect.flip(a.replace(lock, "i3", [real[1]!.oid]))).reason).toBe("expected_mismatch")
      yield* a.release(lock)
      expect((yield* Effect.flip(a.advance(real[3]!.oid, real[1]!.oid))).reason).toBe("expected_mismatch")
      expect((yield* Effect.flip(a.advance(real[1]!.oid, real[3]!.oid))).reason).toBe("expected_mismatch")
      yield* a.advance(real[2]!.oid, real[3]!.oid)
      const elsewhere = store().db
      const broken = makeRefAuthority({
        db: elsewhere,
        gitDir: Path.join(temp("missing"), "nothing.git"),
        lineage,
        owner: "a",
        scratch: temp("scratch"),
        orderOf: () => 0
      })
      expect((yield* Effect.flip(broken.acquire(intentOf("i", tip, 1)))).reason).toBe("unavailable")
      elsewhere.prepare("INSERT INTO l1_ref_intent VALUES (?, 'lost', 1, 'x', 'y', '{}', 'written', 0)").run(lineage)
      expect((yield* Effect.flip(broken.recover())).reason).toBe("unavailable")
    }))

  it.effect("keeps a replayed commit the new base already holds, replaces twice and survives a lapse mid-replay", () =>
    Effect.gen(function*() {
      const root = temp("empty")
      const repo = Path.join(root, "repo")
      // c2 changes a shared file and c3 changes it back: without c2, c3 changes nothing.
      Fs.mkdirSync(repo)
      gitIn(repo, "init", "-q", "-b", "main")
      const oids: Array<string> = []
      for (
        const [file, text] of [["f0.txt", "0"], ["shared.txt", "A"], ["shared.txt", "B"], ["shared.txt", "A"], [
          "other.txt",
          "X"
        ]]
      ) {
        Fs.writeFileSync(Path.join(repo, file!), `${text}\n`)
        gitIn(repo, "add", ".")
        gitIn(repo, "commit", "-q", "-m", `c${oids.length}`)
        oids.push(gitIn(repo, "rev-parse", "HEAD"))
      }
      const gitDir = Path.join(repo, ".git")
      const db = store(Path.join(root, "state"))
      let lapse = false
      const authority = makeRefAuthority({
        db: db.db,
        gitDir,
        lineage,
        owner: "a",
        scratch: root,
        orderOf: (oid) => {
          // The lease lapses while survivors are read back: the replacement must write nothing.
          if (lapse) db.db.prepare("UPDATE l1_ref_lease SET expires = 0").run()
          return Math.max(0, oids.indexOf(oid))
        }
      })
      // Nothing names this intent, and no companion ref exists yet: it never landed.
      db.db.prepare("INSERT INTO l1_ref_intent VALUES (?, 'ghost', 9, 'x', 'y', '{}', 'written', 0)").run(lineage)
      expect(yield* authority.recover()).toEqual([])
      yield* authority.advance(null, oids[4]!)
      const first = yield* authority.acquire(intentOf("i1", oids[4]!, 1))
      const replaced = yield* authority.replace(first, "i1", [oids[2]!])
      // c3's change is already on the new base: it survives as an empty commit, and the replay map names it, so the
      // replacement still accounts for every commit above its base.
      expect(replaced.survivors.map((c) => c.order)).toEqual([3, 4])
      expect(replaced.replay).toEqual([
        { source: oids[3]!, target: replaced.survivors[0]!.oid, empty: true },
        { source: oids[4]!, target: replaced.survivors[1]!.oid, empty: false }
      ])
      // The map is persisted with the replacement, and read back by the oid each commit was replayed as.
      expect(authority.replayed()).toEqual(
        new Map([[replaced.survivors[0]!.oid, oids[3]!], [replaced.survivors[1]!.oid, oids[4]!]])
      )
      yield* authority.release(first)
      const tip = replaced.survivors[1]!.oid
      const second = yield* authority.acquire(intentOf("i2", tip, 2))
      lapse = true
      expect((yield* Effect.flip(authority.replace(second, "i2", [oids[1]!]))).reason).toBe("lease_expired")
      expect(gitIn(gitDir, "--git-dir", gitDir, "rev-parse", refs.managed)).toBe(tip)
      lapse = false
      const third = yield* authority.acquire(intentOf("i3", tip, 3))
      const again = yield* authority.replace(third, "i3", [oids[1]!])
      // Both survivors of the first replacement are replayed again (orders the test's lookup does not know).
      expect(again.survivors.map((c) => c.order)).toEqual([0, 0])
      expect(JSON.parse(gitIn(repo, "cat-file", "blob", refs.intent))).toMatchObject({ intent: "i3", fence: 3 })
      yield* authority.release(third)
      // Someone removed a recovery ref by hand: pruning skips it.
      yield* git(["update-ref", "-d", refs.recovery(1)], { gitDir })
      yield* TestClock.adjust(RECOVERY_RETENTION_MS + 1)
      expect(yield* authority.prune()).toEqual([refs.recovery(3)])
    }))
})
