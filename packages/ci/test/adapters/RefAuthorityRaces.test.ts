import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { isAncestor, replay } from "../../src/adapters/Git.ts"
import { LEASE_MS, makeRefAuthority, refsOf } from "../../src/adapters/RefAuthority.ts"
import type { LockIntent } from "../../src/ports/index.ts"
import { gitIn, repository, store, temp } from "../execution/host.ts"

const lineage = "line-1"
const refs = refsOf(lineage)

const intentOf = (name: string, expected: string, fence: number): LockIntent => ({
  intent: name,
  expected,
  fence,
  generation: fence,
  incident: "incident-1",
  epoch: 0
})

const commitFile = (repo: string, file: string, text: string, message: string): string => {
  Fs.writeFileSync(Path.join(repo, file), `${text}\n`)
  gitIn(repo, "add", ".")
  gitIn(repo, "commit", "-q", "-m", message)
  return gitIn(repo, "rev-parse", "HEAD")
}

const setup = () => {
  const root = temp("race")
  const repo = Path.join(root, "repo")
  const real = repository(repo, 3)
  const gitDir = Path.join(repo, ".git")
  const directory = Path.join(root, "state")
  const orders = new Map(real.map((commit) => [commit.oid, commit.order]))
  // Each owner has its own connection to one store, as two processes would.
  const owner = (name: string) =>
    makeRefAuthority({
      db: store(directory).db,
      gitDir,
      lineage,
      owner: name,
      scratch: Path.join(root, `scratch-${name}`),
      orderOf: (oid) => orders.get(oid)
    })
  return { root, repo, real, gitDir, owner, directory }
}

describe("the ref authority under races and divergence (P19)", () => {
  it.effect("fast-forwards only: a diverged sibling and an unrelated history are refused", () =>
    Effect.gen(function*() {
      const { gitDir, owner, real, repo } = setup()
      const a = owner("a")
      yield* a.advance(null, real[0]!.oid)
      yield* a.advance(real[0]!.oid, real[1]!.oid)
      // A0 -> A1 is held; A0 -> B1 is a sibling whose range A1..B1 is nonempty but which does not descend from A1.
      gitIn(repo, "checkout", "-q", "-b", "side", real[0]!.oid)
      const sibling = commitFile(repo, "side.txt", "B", "b1")
      expect(yield* isAncestor(gitDir, real[1]!.oid, sibling)).toBe(false)
      expect((yield* Effect.flip(a.advance(real[1]!.oid, sibling))).reason).toBe("expected_mismatch")
      gitIn(repo, "checkout", "-q", "--orphan", "alone")
      gitIn(repo, "rm", "-rq", "--cached", ".")
      const unrelated = commitFile(repo, "alone.txt", "U", "u0")
      expect(yield* isAncestor(gitDir, real[1]!.oid, unrelated)).toBe(false)
      expect((yield* Effect.flip(a.advance(real[1]!.oid, unrelated))).reason).toBe("expected_mismatch")
      expect(gitIn(gitDir, "--git-dir", gitDir, "rev-parse", refs.managed)).toBe(real[1]!.oid)
      // The fast-forward is accepted, and a no-op advance to the held tip is too.
      yield* a.advance(real[1]!.oid, real[2]!.oid)
      yield* a.advance(real[2]!.oid, real[2]!.oid)
      expect(gitIn(gitDir, "--git-dir", gitDir, "rev-parse", refs.managed)).toBe(real[2]!.oid)
      // A missing object is an error, never a fast-forward.
      expect((yield* Effect.flip(isAncestor(gitDir, "f".repeat(40), real[2]!.oid)))._tag).toBe("GitError")
    }))

  it.effect("grants exactly one of two racing acquisitions of the next fence", () =>
    Effect.gen(function*() {
      const { owner, real } = setup()
      const a = owner("a")
      const b = owner("b")
      const tip = real[2]!.oid
      yield* a.advance(null, tip)
      const raced = yield* Effect.all([
        Effect.result(a.acquire(intentOf("ia", tip, 1))),
        Effect.result(b.acquire(intentOf("ib", tip, 1)))
      ], { concurrency: 2 })
      const granted = raced.filter((result) => result._tag === "Success")
      expect(granted).toHaveLength(1)
      const lost = raced.find((result) => result._tag === "Failure")!
      expect(lost._tag === "Failure" && lost.failure.reason).toBe("conflict")
    }))

  it.effect("never lets another owner take over a lease, and fences renewal and release on owner and fence", () =>
    Effect.gen(function*() {
      const { owner, real } = setup()
      const a = owner("a")
      const b = owner("b")
      const tip = real[2]!.oid
      yield* a.advance(null, tip)
      const lock = yield* a.acquire(intentOf("shared", tip, 1))
      // The same intent and fence from another owner is not a lost grant: it is refused while live.
      expect((yield* Effect.flip(b.acquire(intentOf("shared", tip, 1)))).reason).toBe("conflict")
      // A forged lock with the live lock's id but another owner or fence renews and releases nothing.
      expect((yield* Effect.flip(b.renew({ ...lock, owner: "b" }))).reason).toBe("stale_fence")
      expect((yield* Effect.flip(b.release({ ...lock, fence: 0 }))).reason).toBe("stale_fence")
      expect((yield* Effect.flip(b.release({ ...lock, owner: "b" }))).reason).toBe("stale_fence")
      yield* a.renew(lock)
      // Once expired, the other owner still cannot claim the old fence; it must take the next one.
      yield* TestClock.adjust(LEASE_MS + 1)
      expect((yield* Effect.flip(b.acquire(intentOf("shared", tip, 1)))).reason).toBe("stale_fence")
      const next = yield* b.acquire(intentOf("shared", tip, 2))
      expect(next).toMatchObject({ owner: "b", fence: 2 })
      expect((yield* Effect.flip(a.renew(lock))).reason).toBe("stale_fence")
      expect((yield* Effect.flip(a.release(lock))).reason).toBe("stale_fence")
      yield* b.release(next)
    }))

  it.effect("replays a merge commit on the spine and runs concurrent replays in their own worktrees", () =>
    Effect.gen(function*() {
      const root = temp("merge")
      const repo = Path.join(root, "repo")
      Fs.mkdirSync(repo)
      gitIn(repo, "init", "-q", "-b", "main")
      const c0 = commitFile(repo, "f0.txt", "0", "c0")
      const c1 = commitFile(repo, "f1.txt", "1", "c1")
      gitIn(repo, "checkout", "-q", "-b", "topic")
      commitFile(repo, "topic.txt", "T", "t1")
      gitIn(repo, "checkout", "-q", "main")
      const c2 = commitFile(repo, "f2.txt", "2", "c2")
      gitIn(repo, "merge", "-q", "--no-ff", "-m", "merge topic", "topic")
      const merge = gitIn(repo, "rev-parse", "HEAD")
      const gitDir = Path.join(repo, ".git")
      const orders = new Map([[c0, 0], [c1, 1], [c2, 2], [merge, 3]])
      const authority = makeRefAuthority({
        db: store(Path.join(root, "state")).db,
        gitDir,
        lineage,
        owner: "a",
        scratch: Path.join(root, "scratch"),
        orderOf: (oid) => orders.get(oid)
      })
      yield* authority.advance(null, merge)
      const lock = yield* authority.acquire(intentOf("drop-c2", merge, 1))
      const replaced = yield* authority.replace(lock, "drop-c2", [c2])
      expect(replaced.survivors.map((commit) => commit.order)).toEqual([3])
      // The merge is replayed as its change against its first parent: the topic file survives, c2's does not.
      const tip = replaced.survivors[0]!.oid
      expect(gitIn(gitDir, "--git-dir", gitDir, "ls-tree", "--name-only", tip).split("\n").sort()).toEqual([
        "f0.txt",
        "f1.txt",
        "topic.txt"
      ])
      const scratch = Path.join(root, "parallel")
      const both = yield* Effect.all([replay(gitDir, c1, [c2], scratch), replay(gitDir, c1, [c2], scratch)], {
        concurrency: 2
      })
      expect(both.map((result) => result.tag)).toEqual(["replayed", "replayed"])
    }))
})
