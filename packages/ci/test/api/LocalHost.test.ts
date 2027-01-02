import * as Effect from "effect/Effect"
import { spawnSync } from "node:child_process"
import Fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import Os from "node:os"
import * as Path from "node:path"
import { describe, expect, it, vi } from "vitest"
import * as Observation from "../../src/adapters/Observation.ts"
import { openState } from "../../src/adapters/State.ts"
import { FactoryError } from "../../src/api/Client.ts"
import { defaultStateDir, isInside, LOCAL_ISSUER, type LocalClient, open } from "../../src/api/LocalHost.ts"
import { signingKeyOf } from "../../src/api/LocalSigning.ts"
import {
  emptyFacts,
  LOCAL_STORE_VERSION,
  type LocalStore,
  LocalStoreVersionError,
  openLocalStore
} from "../../src/api/LocalStore.ts"
import { viewOf } from "../../src/api/LocalView.ts"
import { decodeOutput } from "../../src/api/SemanticDecode.ts"
import type { Operation, Proof } from "../../src/api/Wire.ts"
import { canonicalDigest, lineageOf, stateDigest } from "../../src/chain/index.ts"
import { initialSettings } from "../../src/factory/Preferences.ts"
import { Factory } from "../../src/index.ts"
import { gitIn, temp } from "../execution/host.ts"

const commit = (checkout: string, file: string, text: string, message = file) => {
  Fs.mkdirSync(Path.dirname(Path.join(checkout, file)), { recursive: true })
  Fs.writeFileSync(Path.join(checkout, file), text)
  gitIn(checkout, "add", ".")
  gitIn(checkout, "-c", "commit.gpgsign=false", "commit", "-q", "-m", message)
  return gitIn(checkout, "rev-parse", "HEAD")
}

const repository = (): string => {
  const checkout = Path.join(temp("local-host"), "orchard press")
  Fs.mkdirSync(checkout)
  gitIn(checkout, "init", "-q", "-b", "main")
  commit(checkout, "package.json", JSON.stringify({ scripts: { test: "node -e 0" } }))
  commit(checkout, "src/a.js", "export const a = 1\n")
  return checkout
}

const code = async (promise: Promise<unknown>): Promise<string> =>
  promise.then(() => "ok", (error: unknown) => (error instanceof FactoryError ? error.body.code : String(error)))

let clock = Date.UTC(2026, 0, 1)
const at = () => clock

const opened = (checkout: string, stateDir: string, extra: Partial<Parameters<typeof open>[0]> = {}) =>
  open({ kind: "local", cwd: checkout, stateDir, clock: at, buildFrom: temp("no-build"), ...extra })

const attach = async (client: LocalClient, key = "attach-1", history?: "all" | number) => {
  const operation = await client.attach({
    key,
    rev: (await client.settings({}).catch(() => ({ rev: 0 }))).rev,
    ...(history === undefined ? {} : { history })
  })
  await client.drain()
  return client.operation({ id: operation.id })
}

describe("publishing a local signing identity", () => {
  // Interleave one action after writing the temporary key and before the real atomic link.
  const atPublish = <A>(before: () => void, run: () => A): A => {
    const link = Fs.linkSync
    const publish = vi.spyOn(Fs, "linkSync").mockImplementationOnce((from, to) => {
      before()
      link(from, to)
    })
    try {
      syncBuiltinESMExports()
      return run()
    } finally {
      publish.mockRestore()
      syncBuiltinESMExports()
    }
  }

  it("uses the other writer's key when it wins the first link and removes the losing temporary key", () => {
    const stateDir = temp("racing-signers")
    const read = () => Effect.runSync(signingKeyOf({ stateDir, issuer: LOCAL_ISSUER })).keyId
    let winner: string | undefined
    const loser = atPublish(() => {
      winner = read()
    }, read)
    expect(winner).toBeDefined()
    expect(loser).toBe(winner)
    expect(read()).toBe(winner)
    expect(Fs.readdirSync(Path.join(stateDir, "keys"))).toEqual(["proof-signing.json"])
  })

  it.each([
    Object.assign(new Error("link denied"), { code: "EPERM" }),
    new Error("link refused"),
    "link unavailable"
  ])("rejects a failed link and removes the temporary key (%s)", (failure) => {
    const stateDir = temp("failed-signer")
    const result = atPublish(() => {
      throw failure
    }, () => Effect.runSync(Effect.flip(signingKeyOf({ stateDir, issuer: LOCAL_ISSUER }))))
    expect(result).toBe("signing_key:" + (failure instanceof Error ? failure.message : failure))
    expect(Fs.readdirSync(Path.join(stateDir, "keys"))).toEqual([])
  })
})

describe("the local factory host", () => {
  it("settles a failed worker start and reuses the recovered worker on the next sync", async () => {
    const checkout = repository()
    const client = await opened(checkout, temp("state"))
    const observation = vi.spyOn(Observation, "makeLocalObservation").mockImplementationOnce(() => {
      throw new Error("observation unavailable")
    })
    try {
      expect(await attach(client, "start")).toMatchObject({
        state: "failed",
        issue: { code: "job_failed", message: expect.stringContaining("observation unavailable") }
      })
      expect(await attach(client, "recover")).toMatchObject({ state: "done" })
      const next = await client.sync({ key: "sync-after-recovery", rev: 0 })
      await client.drain()
      expect(await client.operation({ id: next.id })).toMatchObject({ state: "done" })
      expect(observation).toHaveBeenCalledTimes(2)
    } finally {
      observation.mockRestore()
      await client.close()
    }
  })

  it("allows the next operation to recover when the host cannot start discovery", async () => {
    const client = await opened(repository(), temp("reprobe"))
    const repair = async (key: string) => {
      const operation = await client.retryRepair({ key, rev: 0, id: "missing" })
      await client.drain()
      return client.operation({ id: operation.id })
    }
    // A missing executable is a valid observation. Failure to obtain the working
    // directory for a probe means the discovery itself failed.
    const tmpdir = vi.spyOn(Os, "tmpdir")
    const unavailable = () => {
      throw new Error("temporary directory unavailable")
    }
    try {
      syncBuiltinESMExports()
      expect(await attach(client)).toMatchObject({ state: "done" })
      tmpdir.mockImplementationOnce(unavailable)
      expect(await repair("failed-discovery")).toMatchObject({
        state: "failed",
        issue: { code: "job_failed", message: expect.stringContaining("temporary directory unavailable") }
      })
      const missing = { state: "blocked", issue: { code: "missing" } }
      expect(await repair("retry-discovery")).toMatchObject(missing)
      tmpdir.mockImplementationOnce(unavailable)
      expect(await repair("reuse-discovery")).toMatchObject(missing)
    } finally {
      tmpdir.mockRestore()
      syncBuiltinESMExports()
      await client.close()
    }
  })

  it("resolves its state outside the checkout and refuses a state directory inside it", async () => {
    expect(defaultStateDir("/repo", { XDG_STATE_HOME: "/state" })).toMatch(
      /^\/state\/smithers-ci\/factory\/[0-9a-f]{16}$/
    )
    expect(defaultStateDir("/repo", { HOME: "/home/ada" })).toMatch(
      /^\/home\/ada\/\.local\/state\/smithers-ci\/factory\//
    )
    expect(defaultStateDir("/repo", {})).toContain(Path.join(".local", "state", "smithers-ci"))
    expect([
      isInside("/a", "/a"),
      isInside("/a", "/a/b"),
      isInside("/a", "/ab"),
      isInside("/a", "/"),
      isInside("/a", "/a/..foo"),
      isInside("/a", "/a/../b")
    ]).toEqual([true, true, false, false, true, false])
    const checkout = repository()
    await expect(opened(checkout, Path.join(checkout, ".state"))).rejects.toThrow("outside the checkout")
    // The refusal comes before anything is created: the checkout gains no directory.
    await expect(opened(checkout, Path.join(checkout, "..state", "deep"))).rejects.toThrow("outside the checkout")
    expect(Fs.existsSync(Path.join(checkout, ".state"))).toBe(false)
    expect(Fs.existsSync(Path.join(checkout, "..state"))).toBe(false)
    const link = Path.join(temp("link"), "into-checkout")
    Fs.symlinkSync(checkout, link)
    await expect(opened(checkout, Path.join(link, "state"))).rejects.toThrow("outside the checkout")
    expect(Fs.existsSync(Path.join(checkout, "state"))).toBe(false)
    await expect(opened(temp("not-git"), temp("state"))).rejects.toThrow()
    const home = temp("home")
    const client = await open({ kind: "local", cwd: Path.join(checkout, "src"), environment: { XDG_STATE_HOME: home } })
    expect(client.stateDir.startsWith(home)).toBe(true)
    expect(client.checkout).toBe(Fs.realpathSync(checkout))
    await client.close()
  })

  it("refuses an unreadable signing identity before opening a client and leaves the original intact", async () => {
    const stateDir = temp("invalid-signing")
    const directory = Path.join(stateDir, "keys")
    const file = Path.join(directory, "proof-signing.json")
    Fs.mkdirSync(directory)
    Fs.writeFileSync(file, "{}")
    await expect(open({ kind: "local", cwd: repository(), stateDir })).rejects.toThrow(/signing_key:.*unreadable/)
    expect(Fs.readFileSync(file, "utf8")).toBe("{}")
    expect(Fs.readdirSync(directory)).toEqual(["proof-signing.json"])
  })

  it("attaches the last commits of history, reads every record, and writes nothing into the checkout", async () => {
    const checkout = repository()
    const head = gitIn(checkout, "rev-parse", "HEAD")
    const stateDir = temp("state")
    const client = await opened(checkout, stateDir)
    expect(await code(client.status({}))).toBe("missing")
    expect(await code(client.configure({ key: "c0", rev: 0, patch: { confidenceBps: 9500 } }))).toBe("missing")
    const operation = await attach(client, "attach-1", 1)
    expect(operation).toMatchObject({ state: "done", oid: head, issue: null })
    const status = await client.status({})
    expect(status).toMatchObject({
      repo: "orchard-press",
      line: "main",
      phase: "live",
      unsafeHead: head,
      sync: { done: 1, total: 1, gap: 0 },
      scopes: ["read", "attach", "run", "queue", "manage", "repair"]
    })
    expect(status.sync.boundary).toBe(gitIn(checkout, "rev-parse", "HEAD~1"))
    const revision = await client.inspect({ oid: head })
    expect(revision).toMatchObject({ oid: head, verification: "not_requested", proof: null, includedIn: null })
    expect(revision.counts).toEqual({ required: 1, passedFresh: 0, reused: 0, failed: 0, incomplete: 1 })
    expect(revision.checks.items).toMatchObject([{
      status: "pending",
      job: "test",
      source: "package.json",
      evidence: "none"
    }])
    expect(await client.queue({})).toMatchObject({ items: [], next: null })
    expect(await client.repairs({})).toMatchObject({ items: [] })
    expect(await client.cacheSignals({})).toMatchObject({ items: [] })
    expect(await client.cacheSilences({ activeOnly: true })).toMatchObject({ items: [] })
    const events = await client.events({ after: 0 })
    expect(events.items.map((event) => event.type)).toContain("head.unsafe")
    expect(events.items.map((event) => event.type)).toContain("operation.changed")
    expect(gitIn(checkout, "status", "--porcelain")).toBe("")
    expect(Fs.existsSync(Path.join(stateDir, "l2.sqlite"))).toBe(true)
    expect(Fs.existsSync(Path.join(stateDir, "git", "HEAD"))).toBe(true)
    expect(LOCAL_ISSUER).toBe("local-host")
    await client.close()
    expect(await code(client.status({}))).toBe("unavailable")
  })

  it("replays a retried write, refuses a stale one and keeps settings across processes", async () => {
    const checkout = repository()
    const stateDir = temp("state")
    const first = await opened(checkout, stateDir)
    await attach(first)
    const saved = await first.configure({ key: "c1", rev: 0, patch: { confidenceBps: 9500 } })
    expect(saved.state).toBe("done")
    expect(await first.configure({ key: "c1", rev: 0, patch: { confidenceBps: 9500 } })).toEqual(saved)
    expect(await code(first.configure({ key: "c1", rev: 0, patch: { confidenceBps: 9600 } }))).toBe("conflict")
    expect(await code(first.configure({ key: "c2", rev: 0, patch: { confidenceBps: 9600 } }))).toBe("stale")
    const second = await opened(checkout, stateDir)
    expect(await second.settings({})).toMatchObject({ confidenceBps: 9500, rev: 1, hasHint: false })
    await second.hint({ key: "h1", rev: 1, text: "Tests need a database." })
    expect(await first.settings({})).toMatchObject({ hasHint: true, rev: 2 })
    expect(await second.operation({ key: "c1" })).toEqual(await first.operation({ key: "c1" }))
    expect(await code(first.unsilenceCache({ key: "u1", rev: 2, silenceId: "sil-1", reason: "check it" }))).toBe(
      "missing"
    )
    // Events older than 30 days are dropped; a reader before them is told to take a fresh snapshot.
    clock += 31 * 86_400_000
    await first.configure({ key: "c3", rev: 2, patch: { coldHours: 6 } })
    expect(await code(second.events({ after: 0 }))).toBe("expired")
    expect((await second.events({ after: (await second.status({})).seq - 1 })).items).toHaveLength(1)
    await first.close()
    await second.close()
  })

  it("derives live commits after attach, blocks what it cannot do locally, and detaches", async () => {
    const checkout = repository()
    const stateDir = temp("state")
    const client = await opened(checkout, stateDir)
    await attach(client)
    const live = commit(checkout, "src/b.js", "export const b = 2\n")
    const synced = await client.sync({ key: "s1", rev: 0 })
    await client.drain()
    expect(await client.operation({ id: synced.id })).toMatchObject({ state: "done", oid: live })
    const status = await client.status({})
    expect(status).toMatchObject({ unsafeHead: live, sync: { done: 1, total: 1 } })
    expect((await client.inspect({ oid: live })).originalDecision.kind).not.toBe("full_only")
    expect((await client.inspect({ oid: gitIn(checkout, "rev-parse", "HEAD~1") })).originalDecision).toMatchObject({
      kind: "abstained"
    })

    const verify = await client.verify({ key: "v1", rev: 0, oid: live, cold: true })
    await client.drain()
    expect(await client.operation({ id: verify.id })).toMatchObject({
      state: "blocked",
      issue: { code: "build_unavailable" }
    })
    const retried = await client.retryRepair({ key: "r1", rev: 0, id: "r7" })
    await client.drain()
    expect(await client.operation({ id: retried.id })).toMatchObject({ state: "blocked", issue: { code: "missing" } })
    for (
      const [key, write] of [
        ["q1", client.enqueue({ key: "q1", rev: 0, pr: 41, source: live })],
        ["w1", client.withdraw({ key: "w1", rev: 0, pr: 41, source: live })]
      ] as const
    ) {
      const operation = await write
      await client.drain()
      expect([key, await client.operation({ id: operation.id })]).toMatchObject([key, {
        state: "blocked",
        issue: { code: "unsupported_locally" }
      }])
    }

    const detached = await client.detach({ key: "d1", rev: 0 })
    await client.drain()
    expect(await client.operation({ id: detached.id })).toMatchObject({ state: "done" })
    expect((await client.status({})).phase).toBe("detached")
    expect(await code(client.sync({ key: "s2", rev: 0 }))).toBe("missing")
    const again = await attach(client, "attach-2")
    expect(again.state).toBe("done")
    expect((await client.status({})).phase).toBe("live")
    await client.close()
  })

  it("blocks a sync whose tip the checkout no longer has, and fails one it cannot read", async () => {
    const checkout = repository()
    const stateDir = temp("state")
    const client = await opened(checkout, stateDir, { repo: "!!", line: "feature/x" })
    await attach(client)
    expect(await client.status({})).toMatchObject({ repo: "repo", line: "feature-x" })
    gitIn(checkout, "checkout", "-q", "--orphan", "rewritten")
    commit(checkout, "c.txt", "c\n")
    const rewritten = await client.sync({ key: "s1", rev: 0 })
    await client.drain()
    expect(await client.operation({ id: rewritten.id })).toMatchObject({
      state: "blocked",
      issue: { code: "history_rewritten" }
    })
    Fs.rmSync(Path.join(checkout, ".git"), { recursive: true, force: true })
    const lost = await client.sync({ key: "s2", rev: 0 })
    await client.drain()
    expect(await client.operation({ id: lost.id })).toMatchObject({ state: "failed", issue: { code: "sync_failed" } })
    await client.close()
  })

  it("promotes a verified unsafe head to the safe head with Smithers build's own keys", async () => {
    // Each row carries Smithers build's resolved action key and produced outputs, bound to the planned unit's
    // observed inputs and declared outputs; the promotion predicate checks that binding.
    const checkout = repository()
    const client = await open({ kind: "local", cwd: checkout, stateDir: temp("state"), clock: at })
    try {
      await attach(client)
      const head = (await client.status({})).unsafeHead!
      const verify = await client.verify({ key: "v1", rev: 0, oid: head })
      await client.drain()
      expect(await client.operation({ id: verify.id })).toMatchObject({ state: "done", oid: head })
      expect((await client.status({})).safeHead?.oid).toBe(head)
    } finally {
      await client.close()
    }
  })

  it("verifies the named revision, runs cold when asked, and inspects what it verified", async () => {
    const checkout = repository()
    const first = gitIn(checkout, "rev-parse", "HEAD~1")
    const client = await open({ kind: "local", cwd: checkout, stateDir: temp("state"), clock: at })
    const settle = async (started: Promise<Operation>) => {
      const operation = await started
      await client.drain()
      return client.operation({ id: operation.id })
    }
    try {
      await attach(client)
      const head = (await client.status({})).unsafeHead!
      const warm = await settle(client.verify({ key: "v1", rev: 0, oid: head }))
      expect(warm).toMatchObject({ state: "done", oid: head, proof: { oid: head, cold: false } })
      const inspected = await client.inspect({ oid: head })
      expect(inspected.verification).toBe("verified")
      expect(inspected.checks.items.length).toBeGreaterThan(0)
      for (const check of inspected.checks.items) {
        expect(check.status).toBe("passed_fresh")
        expect(check.attempts.some((attempt) => attempt.status === "pass")).toBe(true)
      }
      // A cold run of the safe head measures again, fresh, instead of answering idle.
      const cold = await settle(client.verify({ key: "v2", rev: 0, oid: head, cold: true }))
      expect(cold).toMatchObject({ state: "done", oid: head, issue: null, proof: { oid: head, cold: true } })
      expect(cold.proof!.counts.passedFresh).toBe(cold.proof!.counts.required)
      // An older revision is verified itself, and the safe head does not move back.
      // An older revision is verified itself, or refused by name when its graph is no longer the line's; it is never
      // answered with another revision's proof, and the safe head does not move back.
      const older = await settle(client.verify({ key: "v3", rev: 0, oid: first }))
      expect(older.oid).toBe(first)
      if (older.state === "done") expect(older.proof?.oid).toBe(first)
      else expect(older).toMatchObject({ state: "blocked", proof: null, issue: { code: "stale_graph" } })
      expect((await client.status({})).safeHead?.oid).toBe(head)
      const unknown = await settle(client.verify({ key: "v4", rev: 0, oid: "0".repeat(40) }))
      expect(unknown).toMatchObject({ state: "blocked", proof: null, issue: { code: "unknown_revision" } })
    } finally {
      await client.close()
    }
  })

  it("never settles a red revision done, and shows the incident it opened", async () => {
    const checkout = repository()
    const client = await open({ kind: "local", cwd: checkout, stateDir: temp("state"), clock: at })
    try {
      await attach(client)
      const red = commit(checkout, "package.json", JSON.stringify({ scripts: { test: "node -e process.exit(1)" } }))
      const failed = await client.verify({ key: "v1", rev: 0, oid: red })
      await client.drain()
      const settled = await client.operation({ id: failed.id })
      expect(["failed", "blocked"]).toContain(settled.state)
      expect(settled).toMatchObject({ oid: red, proof: null })
      const inspected = await client.inspect({ oid: red })
      expect(inspected.proof).toBeNull()
      expect(inspected.checks.items.some((check) => check.status === "failed")).toBe(true)
      const repairs = await client.repairs({})
      if (settled.state === "blocked") {
        expect(settled.repair).not.toBeNull()
        expect(repairs.items.map((repair) => repair.id)).toContain(settled.repair)
        expect((await client.status({})).phase).toBe("repairing")
        const retried = await client.retryRepair({ key: "r1", rev: 0, id: settled.repair! })
        await client.drain()
        const retry = await client.operation({ id: retried.id })
        expect(["done", "blocked"]).toContain(retry.state)
        expect(retry.repair).toBe(settled.repair)
      } else {
        expect(settled.issue?.code).toBe("not_verified")
      }
      // A later revision is never reported done without its own proof.
      const fixed = commit(checkout, "package.json", JSON.stringify({ scripts: { test: "node -e 0" } }))
      const again = await client.verify({ key: "v2", rev: 0, oid: fixed })
      await client.drain()
      const after = await client.operation({ id: again.id })
      if (after.state === "done") expect(after.proof?.oid).toBe(fixed)
      else expect(after.proof).toBeNull()
    } finally {
      await client.close()
    }
  })

  it("settles an operation whose process ended unknown when the line is opened again", async () => {
    const checkout = repository()
    const stateDir = temp("state")
    const client = await opened(checkout, stateDir)
    const attached = await attach(client)
    await client.close()
    const gone = spawnSync(process.execPath, ["-e", "0"]).pid!
    const store = openLocalStore(stateDir, "orchard-press", "main", at)
    store.update((record) => ({
      record: {
        ...record,
        requests: record.requests.map((r) => ({ ...r, operation: { ...r.operation, state: "running" as const } })),
        facts: { ...record.facts, jobs: [{ operation: attached.id, pid: gone }] }
      },
      result: undefined
    }))
    store.close()
    const reopened = await opened(checkout, stateDir)
    expect(await reopened.operation({ id: attached.id })).toMatchObject({
      state: "unknown",
      issue: { code: "interrupted" }
    })
    await reopened.close()
  })

  it("shows Layer 1's silences and ends one on a manual unsilence", async () => {
    const checkout = repository()
    const stateDir = temp("state")
    const client = await opened(checkout, stateDir)
    await attach(client)
    await client.close()
    const lineage = lineageOf("local", "orchard-press", "main")
    const l1 = Effect.runSync(openState(Path.join(stateDir, "l1")))
    const state = (await Effect.runPromise(l1.journal.load(lineage)))!
    const rule = {
      id: "silence-1",
      source: "strict_bazel" as const,
      allowedSeverity: "non_catastrophic" as const,
      kind: "recurring_benign_miss" as const,
      targetPattern: "//:test",
      causeFingerprint: canonicalDigest(["cause"]),
      obligationScope: canonicalDigest(["obligation"]),
      scopeDigest: canonicalDigest(["scope"]),
      rationale: "Benign",
      modelDigest: canonicalDigest(["model"]),
      distinctCommitsAtSilence: 3,
      silencedAtOrder: 1,
      silencedAtOid: state.unsafeHead!
    }
    await Effect.runPromise(l1.journal.commit({
      before: stateDigest(state),
      state: { ...state, cache: { ...state.cache, silences: [rule] } },
      verdict: null,
      decision: null,
      requests: [],
      facts: ["silenced"]
    }))
    l1.close()
    const reopened = await opened(checkout, stateDir)
    try {
      expect((await reopened.cacheSilences({})).items).toEqual([
        expect.objectContaining({ id: "silence-1", status: "active" })
      ])
      expect((await reopened.status({})).cacheHealth.activeSilences).toBe(1)
      const ended = await reopened.unsilenceCache({ key: "u1", rev: 0, silenceId: "silence-1", reason: "Investigate" })
      await reopened.drain()
      expect(await reopened.operation({ id: ended.id })).toMatchObject({ state: "done", issue: null })
      expect((await reopened.cacheSilences({})).items).toEqual([
        expect.objectContaining({ id: "silence-1", status: "unsilenced_manual" })
      ])
      expect((await reopened.cacheSilences({ activeOnly: true })).items).toEqual([])
      const after = Effect.runSync(openState(Path.join(stateDir, "l1")))
      expect((await Effect.runPromise(after.journal.load(lineage)))!.cache.silences).toEqual([])
      after.close()
    } finally {
      await reopened.close()
    }
  })

  it("names a detached HEAD's line main and follows events until the client closes", async () => {
    const checkout = repository()
    gitIn(checkout, "checkout", "-q", "--detach")
    const client = await Factory.open({ kind: "local", cwd: checkout, stateDir: temp("state"), clock: at })
    await attach(client)
    expect((await client.status({})).line).toBe("main")
    const seen: Array<string> = []
    const following = (async () => {
      for await (const event of client.watch({ after: 0 })) seen.push(event.type)
    })()
    clock += 1000
    await client.configure({ key: "c1", rev: 0, patch: { coldHours: 12 } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    await client.close()
    await following
    expect(seen).toContain("settings.changed")
  })
})

describe("the local view", () => {
  it("shows a verified revision only with its proof, and blocked checks with their cause", async () => {
    const checkout = repository()
    const head = gitIn(checkout, "rev-parse", "HEAD")
    const stateDir = temp("state")
    const client = await opened(checkout, stateDir)
    await attach(client)
    await client.close()
    const l1 = Effect.runSync(openState(Path.join(stateDir, "l1")))
    const state = (await Effect.runPromise(l1.journal.load(lineageOf("local", "orchard-press", "main"))))!
    l1.close()
    const decisions = new Map(
      state.spine.map((entry) => [entry.oid, {
        decision: {
          id: entry.decision,
          stepId: "s".repeat(64),
          oid: entry.oid,
          epoch: 0,
          graph: "g",
          generation: "a".repeat(64),
          features: "f",
          scores: [],
          abstain: null,
          assumptions: [],
          missing: [],
          reasons: []
        },
        at: 0,
        history: false
      }])
    )
    const counts = { required: 1, passedFresh: 1, reused: 0, failed: 0, incomplete: 0 }
    const proof: Proof = {
      id: "p1",
      oid: head,
      epoch: 0,
      plan: "b".repeat(64),
      verifiedAt: "2026-01-01T00:00:00.000Z",
      cold: true,
      counts
    }
    const blocker = "x".repeat(600)
    const tip = state.spine.at(-1)!
    const blocked = {
      ...state,
      safeHead: { oid: head, tree: tip.tree, proof: "p1", epoch: 0, seq: 1 },
      verifying: { oid: state.spine[0]!.oid, key: "k", subject: "s" },
      spine: state.spine.map((entry, index) =>
        index === 0
          ? entry
          : { ...entry, obligations: entry.obligations.map((obligation) => ({ ...obligation, blocker })) }
      )
    }
    const base = {
      decisions,
      settings: { ...initialSettings(), budgetMinutes: 60 },
      attachedAt: null,
      detached: false,
      sync: { done: 2, total: 2, boundary: null, gap: 0 },
      blockers: [],
      updatedAt: 0,
      now: 0
    }
    const units = tip.obligations.flatMap((obligation) => obligation.units)
    const rows = (status: "passed_fresh" | "reused" | "failed") =>
      units.map((unit) => ({
        unit,
        status,
        attempt: "session-1",
        tries: [status === "failed" ? "fail" as const : "pass" as const],
        failure: status === "failed" ? "f".repeat(64) : null
      }))
    const measurement = { oid: head, proof, rows: rows("passed_fresh"), complete: true, at: 0 }
    const verified = viewOf({
      ...base,
      state: { ...state, safeHead: blocked.safeHead },
      measurements: [measurement]
    })
    const revision = verified.revisions.find((r) => r.oid === head)!
    expect(revision).toMatchObject({ verification: "verified", proof, counts })
    expect(revision.checks.items[0]).toMatchObject({ status: "passed_fresh", evidence: "fresh" })
    expect(revision.checks.items[0]!.attempts).toEqual([
      expect.objectContaining({ status: "pass", cold: true, failure: null, evidence: "fresh" })
    ])
    // The inspect contract holds for a verified revision: a fresh pass shows its passing attempt.
    expect(decodeOutput("inspect", revision).ok).toBe(true)
    expect(verified.status.safeHead).toEqual(proof)
    expect(verified.status.pace).toMatchObject({ budgetMinutes: 60, nextAudit: null })

    // A reused row is shown reused, never fresh.
    const reusedProof = { ...proof, id: "p2", cold: false, counts: { ...counts, passedFresh: 0, reused: 1 } }
    const reused = viewOf({
      ...base,
      state: { ...state, safeHead: { ...blocked.safeHead, proof: "p2" } },
      measurements: [{ ...measurement, proof: reusedProof, rows: rows("reused") }]
    }).revisions.find((r) => r.oid === head)!
    expect(reused.checks.items[0]).toMatchObject({ status: "reused", evidence: "observed" })
    expect(decodeOutput("inspect", reused).ok).toBe(true)

    // A later failed run is shown failed with its failing attempt, and a revoked proof no longer verifies.
    const failedProof = { ...proof, id: "p3", counts: { ...counts, passedFresh: 0, failed: 1 } }
    const failed = viewOf({
      ...base,
      state: { ...state, safeHead: blocked.safeHead },
      measurements: [measurement, { ...measurement, proof: failedProof, rows: rows("failed"), complete: false, at: 1 }]
    }).revisions.find((r) => r.oid === head)!
    expect(failed).toMatchObject({ verification: "failed", proof: null })
    expect(failed.checks.items[0]).toMatchObject({ status: "failed" })
    expect(failed.checks.items[0]!.attempts[0]).toMatchObject({ status: "fail", failure: "f".repeat(64) })
    expect(decodeOutput("inspect", failed).ok).toBe(true)
    const revoked = viewOf({
      ...base,
      state: { ...state, safeHead: null, revoked: ["p1"] },
      measurements: [measurement]
    })
    expect(revoked.revisions.find((r) => r.oid === head)!.proof).toBeNull()
    expect(revoked.status.safeHead).toBeNull()
    const view = viewOf({ ...base, state: blocked, measurements: [] })
    expect(view.revisions[0]!.verification).toBe("running")
    const last = view.revisions.at(-1)!
    expect(last.checks.items[0]).toMatchObject({ status: "blocked", reason: blocker })
    expect(last.blockers[0]!.message).toHaveLength(512)
    expect(last.originalDecision).toMatchObject({ kind: "abstained", reason: "blocked" })
    expect(view.status.safeHead).toBeNull()
    expect(viewOf({ ...base, decisions: new Map(), state, measurements: [] }).revisions).toEqual([])
  })
})

describe("the local Layer 2 store", () => {
  it("keeps facts, requests and events in l2_ tables and rolls a failed change back", () => {
    const directory = temp("l2")
    const store = openLocalStore(directory, "repo", "main", () => 7)
    expect(store.read()).toMatchObject({ attachedAt: null, detachedAt: null, requests: [], facts: emptyFacts(7) })
    expect(() =>
      store.update(() => {
        throw new Error("boom")
      })
    ).toThrow("boom")
    store.update((record) => ({ record: { ...record, attachedAt: 5 }, result: null }))
    expect(store.read().attachedAt).toBe(5)
    const tables =
      (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
        name: string
      }>).map((row) => row.name)
    expect(tables.every((name) => name.startsWith("l2_"))).toBe(true)
    store.close()
  })

  it("stamps its schema version, adopts an unstamped store and refuses a newer one untouched", () => {
    const directory = temp("l2")
    const file = Path.join(directory, "l2.sqlite")
    const version = (store: LocalStore) =>
      (store.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version
    const fresh = openLocalStore(directory, "repo", "main", () => 1)
    expect(version(fresh)).toBe(LOCAL_STORE_VERSION)
    fresh.update((record) => ({ record: { ...record, attachedAt: 3 }, result: null }))
    fresh.db.exec("PRAGMA user_version = 0")
    fresh.close()
    // A store written before versions were stamped keeps its data and is stamped.
    const adopted = openLocalStore(directory, "repo", "main", () => 1)
    expect(version(adopted)).toBe(LOCAL_STORE_VERSION)
    expect(adopted.read().attachedAt).toBe(3)
    adopted.db.exec(`PRAGMA journal_mode = DELETE; PRAGMA user_version = ${LOCAL_STORE_VERSION + 1}`)
    adopted.close()
    const bytes = Fs.readFileSync(file)
    let refused: unknown
    try {
      openLocalStore(directory, "repo", "main", () => 1)
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(LocalStoreVersionError)
    expect(refused).toMatchObject({
      _tag: "LocalStoreVersionError",
      file,
      found: LOCAL_STORE_VERSION + 1,
      supported: LOCAL_STORE_VERSION
    })
    expect(String(refused)).toContain("Upgrade smithers-ci")
    expect(Fs.readFileSync(file).equals(bytes)).toBe(true)
    expect(Fs.existsSync(file + "-wal")).toBe(false)
  })
})
