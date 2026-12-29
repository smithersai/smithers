/**
 * Decision and cleanup branches of the cobuild session: aborts, throttling,
 * wait budgets, terminal records, and stores that cannot be opened.
 *
 * Remote answers come from the injectable `settings.fetch`; nothing opens a socket.
 */
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as Cobuild from "../src/internal/Cobuild.ts"
import { formatDuration } from "../src/Reporter.ts"
import type * as Workspace from "../src/Workspace.ts"

const label = "//:build"

const remoteCache: Workspace.RemoteCacheAccess = {
  endpoint: "https://cache.example.test",
  credentials: { _tag: "split", readTokenEnv: "R", writeTokenEnv: "W" },
  readToken: () => "read-tok",
  writeToken: () => "write-tok",
  publishNamespace: undefined,
  enabled: true
}

const answer = (state: Cobuild.CobuildState, retryAfterMs = 0): Response =>
  new Response(JSON.stringify({ state, retryAfterMs }), {
    status: 200,
    headers: { "content-type": "application/json" }
  })

/** Answers each request with the next scripted reply. */
const scripted = (...replies: ReadonlyArray<() => Response>): typeof globalThis.fetch => {
  const pending = [...replies]
  return (async () => {
    const reply = pending.shift()
    if (reply === undefined) throw new Error("unexpected cobuild request")
    return reply()
  }) as typeof globalThis.fetch
}

const request = (key: string, remotePublishable: boolean) => ({
  label,
  key,
  timeoutMs: 60_000,
  remotePublishable
})

const leaseOf = (decision: Cobuild.EnterDecision): Cobuild.Lease => {
  if (decision._tag !== "run" || decision.lease === undefined) {
    throw new Error(`expected an owned lease, received ${decision._tag}`)
  }
  return decision.lease
}

describe("Cobuild session", () => {
  let root = ""
  let mono = 1_000
  let logs: Array<string> = []
  let warnings: Array<string> = []

  beforeEach(async () => {
    root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smithers-cobuild-"))
    mono = 1_000
    logs = []
    warnings = []
  })

  afterEach(async () => {
    await Fs.rm(root, { recursive: true, force: true })
  })

  const settingsWith = (overrides: Partial<Cobuild.Settings> = {}): Cobuild.Settings => ({
    ...Cobuild.defaultSettings,
    waitBudgetMs: 200,
    busyRetryMs: 40,
    maxPollIntervalMs: 2_000,
    now: () => mono,
    ...overrides
  })

  const open = (overrides: Partial<Cobuild.OpenSessionOptions> = {}): Cobuild.Session => {
    const session = Cobuild.openSession({
      workspaceRoot: root,
      cacheDirectory: ".flows",
      environment: { SMITHERS_COBUILD_CONTEXT: "attempt-branches" },
      remoteCache: undefined,
      log: (line) => logs.push(line),
      warn: (line) => warnings.push(line),
      settings: settingsWith(),
      ...overrides
    })
    if (session === undefined) throw new Error("expected a cobuild session")
    return session
  }

  const openRemote = (
    fetch: typeof globalThis.fetch,
    settings: Partial<Cobuild.Settings> = {},
    overrides: Partial<Cobuild.OpenSessionOptions> = {}
  ): Cobuild.Session => open({ remoteCache, settings: settingsWith({ ...settings, fetch }), ...overrides })

  describe("aborts", () => {
    it("stops on the session signal without counting a target that never waited", async () => {
      const controller = new AbortController()
      controller.abort(new Error("stop"))
      const session = open({ signal: controller.signal })

      expect(await session.enter(request("key", false))).toEqual({ _tag: "aborted" })
      expect(session.summaryLine()).toBeUndefined()
    })

    it("stops on the session signal while the caller's own signal is live", async () => {
      const controller = new AbortController()
      const session = openRemote(scripted(() => answer("busy", 50)), {}, { signal: controller.signal })
      const waiting = { ...request("key", true), signal: new AbortController().signal }

      expect(await session.enter(waiting)).toEqual({ _tag: "defer", retryAfterMs: 50 })
      controller.abort(new Error("stop"))
      expect(await session.enter(waiting)).toEqual({ _tag: "aborted" })
      expect(session.phase(label, "key")).toBe("fresh")
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 dropped")
    })

    it("drops a waiting target when the caller aborts during the request", async () => {
      const controller = new AbortController()
      const session = openRemote(scripted(
        () => answer("busy", 50),
        () => {
          controller.abort(new Error("stop"))
          throw controller.signal.reason
        }
      ))

      expect(await session.enter(request("key", true))).toEqual({ _tag: "defer", retryAfterMs: 50 })
      expect(await session.enter({ ...request("key", true), signal: controller.signal })).toEqual({ _tag: "aborted" })
      expect(session.phase(label, "key")).toBe("fresh")
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 dropped")
    })

    it("counts nothing dropped when the first request is aborted", async () => {
      const controller = new AbortController()
      const session = openRemote(scripted(() => {
        controller.abort(new Error("stop"))
        throw controller.signal.reason
      }))

      expect(await session.enter({ ...request("key", true), signal: controller.signal })).toEqual({ _tag: "aborted" })
      expect(session.summaryLine()).toBeUndefined()
    })

    it("does not own a remote grant that arrives after the abort", async () => {
      const controller = new AbortController()
      const session = openRemote(scripted(() => {
        controller.abort(new Error("stop"))
        return answer("owned")
      }))

      expect(await session.enter({ ...request("key", true), signal: controller.signal })).toEqual({ _tag: "aborted" })
      expect(session.summaryLine()).toBeUndefined()
    })

    it("drops the wait and frees the local lease when a takeover is aborted", async () => {
      const controller = new AbortController()
      let armed = false
      let wallReads = 0
      const owner = open()
      const waiter = open({
        settings: settingsWith({
          wallNow: () => {
            if (armed) {
              wallReads += 1
              // The second read belongs to the local store, inside the acquire.
              if (wallReads === 2) controller.abort(new Error("stop"))
            }
            return Date.now()
          }
        })
      })
      const lease = leaseOf(await owner.enter(request("key", false)))
      try {
        expect(await waiter.enter(request("key", false))).toEqual({ _tag: "defer", retryAfterMs: 40 })
      } finally {
        await lease.abandon()
      }

      armed = true
      expect(await waiter.enter({ ...request("key", false), signal: controller.signal })).toEqual({ _tag: "aborted" })
      expect(waiter.phase(label, "key")).toBe("fresh")
      expect(waiter.summaryLine()).toBe("smthrs: cobuild: 1 dropped")

      const next = leaseOf(await open().enter(request("key", false)))
      expect(next.isOwned()).toBe(true)
      await next.abandon()
    })
  })

  describe("unavailable stores", () => {
    it.each([
      { name: "an Error", cause: new Error("no transport"), detail: "no transport" },
      { name: "a non-Error value", cause: "plain refusal", detail: "plain refusal" }
    ])("falls back to local cobuild when the remote store throws $name", async ({ cause, detail }) => {
      const session = open({
        remoteCache,
        settings: {
          ...settingsWith(),
          get fetch(): typeof globalThis.fetch {
            throw cause
          }
        }
      })

      expect(session.remoteEnabled).toBe(false)
      expect(warnings).toEqual([`smthrs: remote cobuild unavailable (${detail}); using local cobuild`])
      const decision = await session.enter(request("key", true))
      const lease = leaseOf(decision)
      try {
        expect(decision).toMatchObject({ _tag: "run", mode: "local", allowRemotePublish: true, waitedMs: 0 })
      } finally {
        await lease.abandon()
      }
    })

    it.each([
      { name: "an Error", cause: new Error("no disk"), detail: "no disk" },
      { name: "a non-Error value", cause: "plain refusal", detail: "plain refusal" }
    ])("fails open and warns once when the local store throws $name", async ({ cause, detail }) => {
      const session = open({
        settings: {
          ...settingsWith(),
          get terminalTtlMs(): number {
            throw cause
          }
        }
      })
      const failOpen = {
        _tag: "run",
        lease: undefined,
        allowRemotePublish: true,
        mode: "fail-open",
        waitedMs: 0
      }

      expect(await session.enter(request("first", false))).toEqual(failOpen)
      expect(await session.enter(request("second", false))).toEqual(failOpen)
      expect(warnings).toEqual([`smthrs: local cobuild unavailable (${detail}); failing open`])
      expect(session.summaryLine()).toBe("smthrs: cobuild: 2 fail-open")
    })

    it("coordinates an attempt locally, without publication, after a refused credential", async () => {
      const session = openRemote(scripted(() => new Response(null, { status: 403 })))

      expect(await session.enter(request("first", true))).toEqual({
        _tag: "run",
        lease: undefined,
        allowRemotePublish: false,
        mode: "fail-open",
        waitedMs: 0
      })
      const decision = await session.enter(request("second", true))
      const lease = leaseOf(decision)
      try {
        expect(decision).toMatchObject({ _tag: "run", mode: "local", allowRemotePublish: false })
      } finally {
        await lease.abandon()
      }
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 owned, 1 fail-open")
    })
  })

  describe("waiting", () => {
    it("uses the default one-second HTTP backoff and stops at the wait budget", async () => {
      const throttled = () => new Response(null, { status: 429 })
      const session = openRemote(scripted(throttled, throttled), { waitBudgetMs: 1_000 })

      expect(await session.enter(request("key", true))).toEqual({ _tag: "defer", retryAfterMs: 1_000 })
      expect(session.phase(label, "key")).toBe("waiting")
      mono += 1_000
      expect(await session.enter(request("key", true))).toEqual({
        _tag: "run",
        lease: undefined,
        allowRemotePublish: false,
        mode: "fail-open",
        waitedMs: 1_000
      })
      expect(logs).toEqual([`${label}  cobuild wait budget exceeded (${formatDuration(1_000)}); running locally`])
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 fail-open")
    })

    it("caps a throttling interval at the remaining budget", async () => {
      const session = openRemote(
        scripted(() => new Response(null, { status: 429, headers: { "retry-after": "1" } }))
      )

      expect(await session.enter(request("key", true))).toEqual({ _tag: "defer", retryAfterMs: 200 })
    })

    it("bounds busy polls between the floor and the target's remaining timeout", async () => {
      const session = openRemote(scripted(
        () => answer("busy", 0),
        () => answer("busy", 3),
        () => answer("busy", 3),
        () => answer("busy", 3)
      ))
      const timed = { ...request("key", true), timeoutMs: 100 }

      // No interval named: the session's own applies.
      expect(await session.enter(timed)).toEqual({ _tag: "defer", retryAfterMs: 40 })
      // Too eager an interval is raised to the 10 ms floor.
      expect(await session.enter(timed)).toEqual({ _tag: "defer", retryAfterMs: 10 })
      // The floor never outlasts the budget.
      mono += 96
      expect(await session.enter(timed)).toEqual({ _tag: "defer", retryAfterMs: 4 })
      mono += 4
      expect(await session.enter(timed)).toEqual({
        _tag: "run",
        lease: undefined,
        allowRemotePublish: false,
        mode: "fail-open",
        waitedMs: 100
      })
      expect(logs).toEqual([
        `${label}  cobuild busy; waiting (remote)`,
        `${label}  cobuild wait budget exceeded (${formatDuration(100)}); running locally`
      ])
    })

    it("reports the time waited when it takes over a remote lease", async () => {
      const session = openRemote(scripted(() => answer("busy", 50), () => answer("owned")))

      expect(await session.enter(request("key", true))).toEqual({ _tag: "defer", retryAfterMs: 50 })
      mono += 75
      const decision = await session.enter(request("key", true))
      const lease = leaseOf(decision)
      try {
        expect(decision).toMatchObject({ _tag: "run", mode: "remote", allowRemotePublish: true, waitedMs: 75 })
      } finally {
        await lease.abandon()
      }
      expect(logs).toContain(`${label}  cobuild lease acquired after ${formatDuration(75)}`)
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 owned, 1 takeover")
    })

    it("forgets a wait when the target's key changes", async () => {
      const session = openRemote(scripted(() => answer("busy", 50)))
      await session.enter(request("before", true))

      expect(session.phase(label, "before")).toBe("waiting")
      expect(session.phase(label, "after")).toBe("fresh")
      expect(session.phase(label, "before")).toBe("fresh")
    })

    it("forgets a cleared wait without counting a hit or a drop", async () => {
      const session = openRemote(scripted(() => answer("busy", 50)))
      await session.enter(request("key", true))
      session.clearWait(label)

      expect(session.phase(label, "key")).toBe("fresh")
      expect(session.noteWaitedHit(label)).toBeUndefined()
      expect(session.summaryLine()).toBeUndefined()
    })
  })

  describe("terminal records", () => {
    it("shares a failure within one attempt and ends the wait", async () => {
      const session = openRemote(scripted(() => answer("busy", 50), () => answer("failed")))
      await session.enter(request("key", true))
      mono += 75

      expect(await session.enter(request("key", true))).toEqual({ _tag: "failed", mode: "remote", waitedMs: 75 })
      expect(session.phase(label, "key")).toBe("fresh")
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 shared-fail")
    })

    it("runs without publishing when a remote domain reports a prior failure", async () => {
      const session = openRemote(scripted(() => answer("failed")), {}, {
        environment: { SMITHERS_COBUILD_DOMAIN: "github:org/repo:branch:main" }
      })

      expect(await session.enter(request("key", true))).toEqual({
        _tag: "run",
        lease: undefined,
        allowRemotePublish: false,
        mode: "fail-open",
        waitedMs: 0
      })
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 fail-open")
    })

    it("fails open when an acquire is answered with a lost lease", async () => {
      const session = openRemote(scripted(() => answer("lost")))

      expect(await session.enter(request("key", true))).toEqual({
        _tag: "run",
        lease: undefined,
        allowRemotePublish: false,
        mode: "fail-open",
        waitedMs: 0
      })
      expect(session.phase(label, "key")).toBe("fresh")
    })

    it("counts a verified hit once, even when the record was already finished", async () => {
      const session = openRemote(scripted(() => answer("finished")))

      expect(await session.enter(request("key", true))).toEqual({ _tag: "finished", mode: "remote", waitedMs: 0 })
      expect(session.phase(label, "key")).toEqual({ _tag: "finished", mode: "remote" })
      expect(session.noteWaitedHit(label)).toBe(0)
      expect(session.noteWaitedHit(label)).toBeUndefined()
      expect(logs).toEqual([`${label}  cobuild hit after ${formatDuration(0)}`])
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 waited-hit")
    })

    it.each(
      [
        { mode: "local", allowRemotePublish: true },
        { mode: "remote", allowRemotePublish: false }
      ] as const
    )("runs an untracked $mode miss with publication $allowRemotePublish", ({ allowRemotePublish, mode }) => {
      const session = open()

      expect(session.onFinishedWithoutHit({ label, mode, timeoutMs: 60_000 })).toEqual({
        _tag: "run",
        lease: undefined,
        allowRemotePublish,
        mode: "fail-open",
        waitedMs: 0
      })
      expect(logs).toEqual([`${label}  cobuild finished with no verified cache hit; running locally`])
      expect(session.summaryLine()).toBe("smthrs: cobuild: 1 fail-open")
    })

    it("stops retrying a finished miss once the budget is spent", async () => {
      const session = openRemote(scripted(() => answer("finished")), {
        finishedMissRetries: 5,
        finishedMissDelayMs: 20
      })
      const miss = { label, mode: "remote", timeoutMs: 100 } as const
      await session.enter(request("key", true))

      expect(session.onFinishedWithoutHit(miss)).toEqual({ _tag: "defer", retryAfterMs: 20 })
      mono += 100
      expect(session.onFinishedWithoutHit(miss)).toEqual({
        _tag: "run",
        lease: undefined,
        allowRemotePublish: false,
        mode: "fail-open",
        waitedMs: 100
      })
      expect(session.phase(label, "key")).toBe("fresh")
    })

    it.each([
      { status: 503, allowRemotePublish: false },
      { status: 404, allowRemotePublish: true }
    ])(
      "allows publication $allowRemotePublish for a local miss after the coordinator answers $status",
      async ({ allowRemotePublish, status }) => {
        const session = openRemote(scripted(() => new Response(null, { status })), {
          consecutiveFailureLimit: 1,
          finishedMissRetries: 0
        })
        await session.enter({ ...request("probe", true), label: "//:probe" })
        const lease = leaseOf(await open().enter(request("key", false)))
        await lease.finish()

        expect(await session.enter(request("key", true))).toEqual({ _tag: "finished", mode: "local", waitedMs: 0 })
        expect(session.onFinishedWithoutHit({ label, mode: "local", timeoutMs: 60_000 })).toEqual({
          _tag: "run",
          lease: undefined,
          allowRemotePublish,
          mode: "fail-open",
          waitedMs: 0
        })
      }
    )
  })

  it("reports each target's lost lease once", () => {
    const session = open()
    expect(session.summaryLine()).toBeUndefined()

    session.noteLeaseLost("//:a")
    session.noteLeaseLost("//:a")
    expect(Cobuild.refusalOf("aborted")).toBe("cobuild aborted")
    expect(Cobuild.refusalOf("failed")).toContain("failed on another runner")
    expect(session.holds("//:c", { isOwned: () => true })).toBe(true)
    expect(session.holds("//:b", { isOwned: () => false })).toBe(false)

    expect(logs).toEqual([
      "//:a  cobuild lease lost; remote publication skipped",
      "//:b  cobuild lease lost; remote publication skipped"
    ])
    expect(session.summaryLine()).toBe("smthrs: cobuild: 2 lease-lost")
  })
})
