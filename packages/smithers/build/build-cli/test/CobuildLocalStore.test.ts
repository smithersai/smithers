/**
 * Branch tests for the local cobuild store: record validation, lease fencing,
 * locked rechecks, abandoned mutex recovery, and failure propagation.
 *
 * The injected clock doubles as a deterministic interleaving point: `send`
 * reads it while holding the mutex, just before it rereads the record.
 */
import * as NodeFs from "node:fs"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type LocalStoreOptions, openLocalStore } from "../src/internal/CobuildLocalStore.ts"
import { cobuildKey, type CobuildOp, type CobuildStore } from "../src/internal/CobuildProtocol.ts"

const id = cobuildKey("attempt", "local-store-branches")
const owner = "a".repeat(32)
const peer = "b".repeat(32)
const recordName = `${id}.json`
const lockName = `${id}.lock`

const owned = { ok: true, state: "owned", retryAfterMs: 0 }
const lost = { ok: true, state: "lost", retryAfterMs: 0 }
const finished = { ok: true, state: "finished", retryAfterMs: 0 }
const failed = { ok: true, state: "failed", retryAfterMs: 0 }
const aborted = { ok: false, kind: "aborted", reason: "aborted" }
const busy = (retryAfterMs: number) => ({ ok: true, state: "busy", retryAfterMs })

const liveRecord = { v: 1, status: "active", owner, expiresAtMs: 20_000, updatedAtMs: 9_000 }
const liveText = JSON.stringify(liveRecord)

const tempDirs: Array<string> = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await Fs.rm(dir, { recursive: true, force: true })
})

const makeTempDir = async (): Promise<string> => {
  const dir = await Fs.realpath(await Fs.mkdtemp(Path.join(Os.tmpdir(), "smithers-cobuild-")))
  tempDirs.push(dir)
  return dir
}

interface Fixture {
  readonly store: CobuildStore
  readonly shard: string
  readonly record: string
  readonly lock: string
}

const openFixture = async (
  options: Omit<LocalStoreOptions, "workspaceRoot" | "cacheDirectory"> = {}
): Promise<Fixture> => {
  const root = await makeTempDir()
  const store = await openLocalStore({
    workspaceRoot: root,
    cacheDirectory: ".flows",
    leaseTtlMs: 1_000,
    terminalTtlMs: 5_000,
    staleLockMs: 60_000,
    now: () => 10_000,
    ...options
  })
  const shard = Path.join(root, ".flows", "cobuild", id.slice(0, 2))
  await Fs.mkdir(shard)
  return { store, shard, record: Path.join(shard, recordName), lock: Path.join(shard, lockName) }
}

const readJson = async (path: string): Promise<unknown> => JSON.parse(await Fs.readFile(path, "utf8")) as unknown

const entries = async (directory: string): Promise<Array<string>> => (await Fs.readdir(directory)).sort()

const makeStale = async (path: string): Promise<void> => {
  const old = new Date(Date.now() - 600_000)
  await Fs.utimes(path, old, old)
}

/** Leaves a stale lock, its stale guard, and a recovery claim, as two crashed reclaimers would. */
const abandonReclaim = async (lock: string): Promise<{ readonly guard: string; readonly recovery: string }> => {
  await Fs.writeFile(lock, "crashed")
  await makeStale(lock)
  const guard = `${lock}.${(await Fs.lstat(lock, { bigint: true })).ino}.reclaim`
  await Fs.writeFile(guard, "")
  await makeStale(guard)
  const recovery = `${guard}.${(await Fs.lstat(guard, { bigint: true })).ino}.reclaim`
  await Fs.writeFile(recovery, "")
  return { guard, recovery }
}

describe("CobuildLocalStore record validation", () => {
  const invalidRecords: ReadonlyArray<{ readonly name: string; readonly content: string | Buffer }> = [
    { name: "an empty file", content: "" },
    { name: "malformed JSON", content: "{" },
    { name: "a null document", content: "null" },
    { name: "a primitive document", content: "1" },
    { name: "an array document", content: `[${liveText}]` },
    { name: "an unknown version", content: JSON.stringify({ ...liveRecord, v: 2 }) },
    { name: "an unknown status", content: JSON.stringify({ ...liveRecord, status: "paused" }) },
    { name: "a non-string owner", content: JSON.stringify({ ...liveRecord, owner: 7 }) },
    { name: "a malformed owner", content: JSON.stringify({ ...liveRecord, owner: "A".repeat(32) }) },
    { name: "a non-numeric expiry", content: JSON.stringify({ ...liveRecord, expiresAtMs: "20000" }) },
    { name: "an infinite expiry", content: liveText.replace("20000", "1e999") },
    { name: "a non-numeric update time", content: JSON.stringify({ ...liveRecord, updatedAtMs: null }) },
    { name: "an infinite update time", content: liveText.replace("9000", "1e999") },
    {
      name: "invalid UTF-8",
      content: Buffer.concat([
        Buffer.from(`${liveText.slice(0, -1)},"note":"`),
        Buffer.from([0xff]),
        Buffer.from("\"}")
      ])
    }
  ]

  it.each(invalidRecords)("grants no lease from $name and lets a peer replace it", async ({ content }) => {
    const { record, shard, store } = await openFixture()
    await Fs.writeFile(record, content)

    expect(await store.send(id, "renew", owner)).toEqual(lost)
    expect(await Fs.readFile(record)).toEqual(Buffer.from(content))

    expect(await store.send(id, "acquire", peer)).toEqual(owned)
    expect(await readJson(record)).toEqual({
      v: 1,
      status: "active",
      owner: peer,
      expiresAtMs: 11_000,
      updatedAtMs: 10_000
    })
    expect(await entries(shard)).toEqual([recordName])
  })

  it("accepts a record of exactly 4096 bytes and ignores one byte more", async () => {
    const { record, store } = await openFixture()
    await Fs.writeFile(record, liveText.padEnd(4_096))
    expect(await store.send(id, "acquire", peer)).toEqual(busy(500))
    await Fs.writeFile(record, liveText.padEnd(4_097))
    expect(await store.send(id, "acquire", peer)).toEqual(owned)
  })

  it.each(["symbolic", "hard"] as const)("replaces a %s link without writing through it", async (kind) => {
    const { record, store } = await openFixture()
    const target = Path.join(await makeTempDir(), "target.json")
    await Fs.writeFile(target, liveText)
    await (kind === "symbolic" ? Fs.symlink(target, record) : Fs.link(target, record))

    expect(await store.send(id, "renew", owner)).toEqual(lost)
    expect(await store.send(id, "acquire", peer)).toEqual(owned)
    expect(await Fs.readFile(target, "utf8")).toBe(liveText)
    expect((await Fs.lstat(record)).isFile()).toBe(true)
    expect(await readJson(record)).toMatchObject({ owner: peer })
  })
})

describe("CobuildLocalStore lease fencing", () => {
  it("applies the default lease, terminal, and busy intervals", async () => {
    const { record, store } = await openFixture({
      leaseTtlMs: undefined,
      terminalTtlMs: undefined,
      busyRetryMs: undefined,
      staleLockMs: undefined
    })
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(await readJson(record)).toEqual({
      v: 1,
      status: "active",
      owner,
      expiresAtMs: 40_000,
      updatedAtMs: 10_000
    })
    expect(await store.send(id, "acquire", peer)).toEqual(busy(500))
    expect(await store.send(id, "finish", owner)).toEqual(finished)
    expect(await readJson(record)).toEqual({
      v: 1,
      status: "finished",
      owner,
      expiresAtMs: 3_610_000,
      updatedAtMs: 10_000
    })
  })

  it("extends a live lease when its owner acquires again", async () => {
    let nowMs = 10_000
    const { record, store } = await openFixture({ now: () => nowMs })
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    nowMs = 10_600
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(await readJson(record)).toEqual({
      v: 1,
      status: "active",
      owner,
      expiresAtMs: 11_600,
      updatedAtMs: 10_600
    })
  })

  it("bounds busy retries by the remaining lease and allows takeover exactly at expiry", async () => {
    let nowMs = 10_000
    const { store } = await openFixture({ now: () => nowMs })
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    nowMs = 10_800
    expect(await store.send(id, "acquire", peer)).toEqual(busy(200))
    nowMs = 10_997
    expect(await store.send(id, "acquire", peer)).toEqual(busy(10))
    nowMs = 11_000
    expect(await store.send(id, "renew", owner)).toEqual(lost)
    expect(await store.send(id, "acquire", peer)).toEqual(owned)
  })

  it.each(["renew", "finish", "fail"] as const)("%s without a record is lost and creates nothing", async (op) => {
    const { shard, store } = await openFixture()
    expect(await store.send(id, op, owner)).toEqual(lost)
    expect(await entries(shard)).toEqual([])
  })

  const terminalCases: ReadonlyArray<{
    readonly op: CobuildOp
    readonly other: CobuildOp
    readonly answer: typeof finished
  }> = [
    { op: "finish", other: "fail", answer: finished },
    { op: "fail", other: "finish", answer: failed }
  ]

  it.each(terminalCases)("$op is idempotent, final, and never extends its record", async ({ answer, op, other }) => {
    let nowMs = 10_000
    const { record, store } = await openFixture({ now: () => nowMs })
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(await store.send(id, op, owner)).toEqual(answer)
    const written = await Fs.readFile(record, "utf8")
    expect(JSON.parse(written)).toEqual({
      v: 1,
      status: answer.state,
      owner,
      expiresAtMs: 15_000,
      updatedAtMs: 10_000
    })

    nowMs = 14_999
    expect(await store.send(id, op, owner)).toEqual(answer)
    expect(await store.send(id, op, peer)).toEqual(lost)
    expect(await store.send(id, other, owner)).toEqual(lost)
    expect(await store.send(id, "renew", owner)).toEqual(lost)
    nowMs = 15_000
    expect(await store.send(id, op, owner)).toEqual(lost)
    expect(await Fs.readFile(record, "utf8")).toBe(written)
  })

  it("refuses to fail an expired active lease", async () => {
    let nowMs = 10_000
    const { record, store } = await openFixture({ now: () => nowMs })
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    nowMs = 11_000
    expect(await store.send(id, "fail", owner)).toEqual(lost)
    expect(await readJson(record)).toMatchObject({ status: "active", expiresAtMs: 11_000 })
  })
})

describe("CobuildLocalStore locked recheck", () => {
  const races = [
    { name: "a peer finish", record: { ...liveRecord, owner: peer, status: "finished" }, answer: finished },
    { name: "a peer failure", record: { ...liveRecord, owner: peer, status: "failed" }, answer: failed },
    { name: "a live peer lease", record: { ...liveRecord, owner: peer, expiresAtMs: 10_120 }, answer: busy(120) },
    { name: "its own expired lease", record: { ...liveRecord, expiresAtMs: 10_000 }, answer: lost }
  ]

  it.each(races)("observes $name written after the lock-free read", async ({ answer, record: raced }) => {
    const observedLocks: Array<boolean> = []
    let onClock = (): void => undefined
    const { lock, record, shard, store } = await openFixture({
      now: () => {
        onClock()
        return 10_000
      }
    })
    onClock = () => {
      observedLocks.push(NodeFs.existsSync(lock))
      NodeFs.writeFileSync(record, JSON.stringify(raced))
    }

    expect(await store.send(id, "acquire", owner)).toEqual(answer)
    // With no initial record, the only clock read happens under the mutex.
    expect(observedLocks).toEqual([true])
    expect(await readJson(record)).toEqual(raced)
    expect(await entries(shard)).toEqual([recordName])
  })

  it("leaves a successor's lock in place when its own lock was replaced", async () => {
    let onClock = (): void => undefined
    const { lock, shard, store } = await openFixture({
      now: () => {
        onClock()
        return 10_000
      }
    })
    // Both files exist before the rename, so their inodes must differ.
    const successor = Path.join(shard, "successor")
    await Fs.writeFile(successor, "successor")
    onClock = () => NodeFs.renameSync(successor, lock)

    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(await Fs.readFile(lock, "utf8")).toBe("successor")
  })

  it("completes when its lock disappears before cleanup", async () => {
    let onClock = (): void => undefined
    const { lock, shard, store } = await openFixture({
      now: () => {
        onClock()
        return 10_000
      }
    })
    onClock = () => NodeFs.unlinkSync(lock)
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(await entries(shard)).toEqual([recordName])
  })
})

describe("CobuildLocalStore contention", () => {
  it("caps the contention retry at a shorter busy interval", async () => {
    const { lock, store } = await openFixture({ busyRetryMs: 7 })
    await Fs.writeFile(lock, "held")
    expect(await store.send(id, "acquire", owner)).toEqual(busy(7))
    expect(await Fs.readFile(lock, "utf8")).toBe("held")
  })

  it("never reclaims an old lock path that is not a regular file", async () => {
    const { lock, shard, store } = await openFixture()
    await Fs.mkdir(lock)
    await makeStale(lock)
    expect(await store.send(id, "acquire", owner)).toEqual(busy(25))
    expect((await Fs.lstat(lock)).isDirectory()).toBe(true)
    expect(await entries(shard)).toEqual([lockName])
  })

  it("never reclaims through an old guard path that is not a regular file", async () => {
    const { lock, store } = await openFixture()
    await Fs.writeFile(lock, "crashed")
    await makeStale(lock)
    const guard = `${lock}.${(await Fs.lstat(lock, { bigint: true })).ino}.reclaim`
    await Fs.mkdir(guard)
    await makeStale(guard)
    expect(await store.send(id, "acquire", owner)).toEqual(busy(25))
    expect(await Fs.readFile(lock, "utf8")).toBe("crashed")
    expect((await Fs.lstat(guard)).isDirectory()).toBe(true)
  })

  it("backs off from a fresh recovery claim, then clears it once stale", async () => {
    const { lock, shard, store } = await openFixture()
    const { guard, recovery } = await abandonReclaim(lock)
    const abandoned = [lock, guard, recovery].map((path) => Path.basename(path)).sort()

    expect(await store.send(id, "acquire", owner)).toEqual(busy(25))
    expect(await entries(shard)).toEqual(abandoned)

    await makeStale(recovery)
    expect(await store.send(id, "acquire", owner)).toEqual(busy(25))
    expect(await entries(shard)).toEqual([lock, guard].map((path) => Path.basename(path)).sort())

    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(await entries(shard)).toEqual([recordName])
  })

  it("retries a renewal within one call until abandoned reclaim files are gone", async () => {
    const { lock, record, shard, store } = await openFixture()
    await Fs.writeFile(record, liveText)
    const { recovery } = await abandonReclaim(lock)
    await makeStale(recovery)

    expect(await store.send(id, "renew", owner, new AbortController().signal)).toEqual(owned)
    expect(await readJson(record)).toEqual({ ...liveRecord, expiresAtMs: 11_000, updatedAtMs: 10_000 })
    expect(await entries(shard)).toEqual([recordName])
  })

  it("retries a release within one call until abandoned reclaim files are gone", async () => {
    const { lock, record, shard, store } = await openFixture()
    await Fs.writeFile(record, liveText)
    const { recovery } = await abandonReclaim(lock)
    await makeStale(recovery)

    await store.release?.(id, owner)
    expect(await entries(shard)).toEqual([])
  })
})

describe("CobuildLocalStore refusal and failure propagation", () => {
  it("answers an already aborted request before validating or touching files", async () => {
    const { shard, store } = await openFixture()
    expect(await store.send("invalid", "acquire", owner, AbortSignal.abort())).toEqual(aborted)
    expect(await store.send(id, "acquire", owner, AbortSignal.abort())).toEqual(aborted)
    expect(await entries(shard)).toEqual([])
  })

  it.each(["acquire", "renew"] as const)("aborts %s before taking the mutex", async (op) => {
    const { shard, store } = await openFixture()
    const controller = new AbortController()
    // `send` has passed its entry check and is suspended on its first file read.
    const pending = store.send(id, op, owner, controller.signal)
    controller.abort()
    expect(await pending).toEqual(aborted)
    expect(await entries(shard)).toEqual([])
  })

  it("rejects invalid identifiers and nonces without changing a live lease", async () => {
    const { record, store } = await openFixture()
    await Fs.writeFile(record, liveText)
    const refusal = { ok: false, kind: "unavailable", reason: "invalid cobuild id or owner nonce" }
    expect(await store.send(`../${id}`, "acquire", owner)).toEqual(refusal)
    expect(await store.send(id, "finish", owner.toUpperCase())).toEqual(refusal)
    await store.release?.(`../${id}`, owner)
    await store.release?.(id, owner.toUpperCase())
    expect(await Fs.readFile(record, "utf8")).toBe(liveText)
  })

  it("reports a failed record replacement and removes its temporary file and lock", async () => {
    const { record, shard, store } = await openFixture()
    await Fs.mkdir(record)
    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unavailable",
      reason: expect.stringContaining("EISDIR")
    })
    expect(await entries(shard)).toEqual([recordName])
    expect((await Fs.lstat(record)).isDirectory()).toBe(true)
  })

  it("reports a shard that is a file, while release stays best-effort", async () => {
    const { shard, store } = await openFixture()
    await Fs.rmdir(shard)
    await Fs.writeFile(shard, "not a directory")
    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unavailable",
      reason: expect.stringContaining("ENOTDIR")
    })
    await expect(store.release?.(id, owner)).resolves.toBeUndefined()
    expect(await Fs.readFile(shard, "utf8")).toBe("not a directory")
  })

  it.skipIf(process.platform === "win32")("propagates an unresolvable shard link", async () => {
    const { shard, store } = await openFixture()
    await Fs.rmdir(shard)
    await Fs.symlink(shard, shard)
    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unavailable",
      reason: expect.stringContaining("ELOOP")
    })
    expect(await Fs.readlink(shard)).toBe(shard)
  })

  it.skipIf(process.platform === "win32")("rejects opening a store whose root cannot be resolved", async () => {
    const root = await makeTempDir()
    const cobuildRoot = Path.join(root, ".flows", "cobuild")
    await Fs.mkdir(Path.dirname(cobuildRoot))
    await Fs.symlink(cobuildRoot, cobuildRoot)
    await expect(openLocalStore({ workspaceRoot: root, cacheDirectory: ".flows" })).rejects.toMatchObject({
      code: "ELOOP"
    })
  })
})

describe("CobuildLocalStore interrupted writes", () => {
  it.each([false, true])("cleans up only its own failed lock (replaced=%s)", async (replace) => {
    const { lock, shard, store } = await openFixture({
      open: async (path, flags) => {
        const handle = await Fs.open(path, flags)
        if (path === lock) {
          handle.writeFile = async () => {
            if (replace) {
              await Fs.rename(lock, lock + ".old")
              await Fs.writeFile(lock, "successor")
            }
            throw new Error("lock write failed")
          }
        }
        return handle
      }
    })
    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unavailable",
      reason: expect.stringContaining("lock write failed")
    })
    if (replace) expect(await Fs.readFile(lock, "utf8")).toBe("successor")
    else expect(await entries(shard)).toEqual([])
  })
})

describe("CobuildLocalStore file boundaries", () => {
  it("uses a sibling cache selected by the host", async () => {
    const root = await makeTempDir()
    const workspaceRoot = Path.join(root, "workspace")
    await Fs.mkdir(workspaceRoot)
    const store = await openLocalStore({ workspaceRoot, cacheDirectory: "../shared" })
    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(await entries(workspaceRoot)).toEqual([])
    expect(await entries(Path.join(root, "shared", "cobuild", id.slice(0, 2)))).toEqual([recordName])
  })

  it.each(["missing", "replaced", "truncated"])("rejects a record %s during inspection", async (fault) => {
    let touched = false
    const { record, store } = await openFixture({
      open: async (path, flags) => {
        if (path !== record) return Fs.open(path, flags)
        touched = true
        if (fault === "missing") await Fs.unlink(path)
        if (fault === "replaced") {
          await Fs.rename(path, path + ".old")
          await Fs.writeFile(path, liveText)
        }
        const handle = await Fs.open(path, flags)
        if (fault === "truncated") {
          const before = await handle.stat({ bigint: true })
          await Fs.truncate(path)
          // Preserve the size seen before truncation so the next read observes EOF.
          return Object.assign(handle, { stat: async () => before })
        }
        return handle
      }
    })
    await Fs.writeFile(record, liveText)
    expect(await store.send(id, "renew", owner)).toEqual(lost)
    expect(touched).toBe(true)
  })

  it("leaves the lock for recovery if a write and its identity check both fail", async () => {
    const { lock, store } = await openFixture({
      open: async (path, flags) => {
        const handle = await Fs.open(path, flags)
        handle.writeFile = async () => {
          throw new Error("lock write failed")
        }
        handle.stat = async () => {
          throw new Error("lock stat failed")
        }
        return handle
      }
    })
    expect(await store.send(id, "acquire", owner)).toMatchObject({
      ok: false,
      kind: "unavailable",
      reason: expect.stringContaining("lock write failed")
    })
    expect((await Fs.stat(lock)).isFile()).toBe(true)
  })

  it("removes an incomplete temporary record after a failed write", async () => {
    const { shard, store } = await openFixture({
      open: async (path, flags) => {
        const handle = await Fs.open(path, flags)
        if (path.endsWith(".tmp")) {
          handle.writeFile = async () => {
            throw new Error("full disk")
          }
        }
        return handle
      }
    })
    expect(await store.send(id, "acquire", owner)).toMatchObject({
      ok: false,
      kind: "unavailable",
      reason: expect.stringContaining("full disk")
    })
    expect(await entries(shard)).toEqual([])
  })

  it("cancels a sleeping renewal without leaving a timer or changing the lease", async () => {
    const { lock, record, store } = await openFixture()
    await Fs.writeFile(lock, "another worker")
    await Fs.writeFile(record, liveText)
    const controller = new AbortController()
    const signal = controller.signal
    const register = signal.addEventListener.bind(signal)
    // Freeze only the retry clock. Cancel once the real listener is installed,
    // so neither file system latency nor the first retry can win the race.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      vi.spyOn(signal, "addEventListener").mockImplementationOnce((type, listener, options) => {
        register(type, listener, options)
        controller.abort()
      })
      expect(await store.send(id, "renew", owner, signal)).toEqual(aborted)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    expect(await Fs.readFile(lock, "utf8")).toBe("another worker")
    expect(await Fs.readFile(record, "utf8")).toBe(liveText)
  })

  it("returns an abort when a renewal is cancelled during lock acquisition", async () => {
    const controller = new AbortController()
    const { lock, store } = await openFixture({
      open: async (path, flags) => {
        if (path === lock) controller.abort()
        return Fs.open(path, flags)
      }
    })
    await Fs.writeFile(lock, "another worker")
    expect(await store.send(id, "renew", owner, controller.signal)).toEqual(aborted)
    expect(await Fs.readFile(lock, "utf8")).toBe("another worker")
  })
})

it("leaves both lock and guard alone when a live reclaimer replaces the abandoned guard", async () => {
  let guard = ""
  let recovery = ""
  const { lock, store } = await openFixture({
    open: async (path, flags) => {
      const handle = await Fs.open(path, flags)
      if (path === recovery) {
        await Fs.rename(guard, guard + ".old")
        await Fs.writeFile(guard, "live")
      }
      return handle
    }
  })
  const abandoned = await abandonReclaim(lock)
  guard = abandoned.guard
  recovery = abandoned.recovery
  await Fs.unlink(recovery)
  expect(await store.send(id, "acquire", owner)).toEqual(busy(25))
  expect(await Fs.readFile(guard, "utf8")).toBe("live")
  expect(await Fs.readFile(lock, "utf8")).toBe("crashed")
})

it("never removes a successor's recovery file during cleanup", async () => {
  let guard = ""
  const { lock, store } = await openFixture({
    open: async (path, flags) => {
      const handle = await Fs.open(path, flags)
      if (path === guard) {
        await Fs.rename(path, path + ".old")
        await Fs.writeFile(path, "successor")
      }
      return handle
    }
  })
  await Fs.writeFile(lock, "stale")
  await makeStale(lock)
  guard = `${lock}.${(await Fs.lstat(lock, { bigint: true })).ino}.reclaim`
  expect(await store.send(id, "acquire", owner)).toEqual(owned)
  expect(await Fs.readFile(guard, "utf8")).toBe("successor")
})
