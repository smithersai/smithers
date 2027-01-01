import * as ChildProcess from "node:child_process"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import * as Url from "node:url"
import { describe, expect, it, vi } from "vitest"
import * as Host from "../../src/api/LocalHost.ts"
import type { Operation } from "../../src/api/Wire.ts"
import { runFactory } from "../../src/cli/FactoryCli.ts"
import {
  countsText,
  queueText,
  repairText,
  revisionText,
  short,
  signalText,
  silenceText,
  statusText
} from "../../src/cli/FactoryText.ts"
import { gitIn, temp } from "../execution/host.ts"

const commit = (checkout: string, file: string, text: string) => {
  Fs.mkdirSync(Path.dirname(Path.join(checkout, file)), { recursive: true })
  Fs.writeFileSync(Path.join(checkout, file), text)
  gitIn(checkout, "add", ".")
  gitIn(checkout, "-c", "commit.gpgsign=false", "commit", "-q", "-m", file)
  return gitIn(checkout, "rev-parse", "HEAD")
}

async function* lines(...parts: ReadonlyArray<string | Uint8Array>) {
  for (const part of parts) yield part
}

const harness = () => {
  const checkout = Path.join(temp("factory-cli"), "press")
  Fs.mkdirSync(checkout)
  gitIn(checkout, "init", "-q", "-b", "main")
  commit(checkout, "package.json", JSON.stringify({ scripts: { test: "node -e 0" } }))
  const environment = { PATH: String(process.env["PATH"]), HOME: temp("home"), SMITHERS_CI_STATE_DIR: temp("state") }
  const run = async (args: ReadonlyArray<string>, stdin: ReadonlyArray<string | Uint8Array> = []) => {
    let stdout = ""
    let stderr = ""
    const code = await runFactory(args, checkout, environment, {
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: (text) => (stderr += text) },
      stdin: lines(...stdin)
    }, "1.2.3")
    return { code, stdout, stderr, json: () => JSON.parse(stdout.trim().split("\n").at(-1)!) }
  }
  return { checkout, environment, run }
}

const launcher = new URL("../../bin/smithers-ci.mjs", import.meta.url)

/** The launcher's router: the one place that decides between the factory and the legacy commands. */
const { isFactoryInvocation, normalizeArgs } = (await import(launcher.href)) as {
  readonly isFactoryInvocation: (args: ReadonlyArray<string>) => boolean
  readonly normalizeArgs: (args: ReadonlyArray<string>) => ReadonlyArray<string>
}

/** Run the real launcher from a checkout with private state, and report how it answered. */
const launch = (cwd: string, ...args: ReadonlyArray<string>) => {
  const result = ChildProcess.spawnSync(process.execPath, [Url.fileURLToPath(launcher), ...args], {
    cwd,
    env: {
      PATH: process.env["PATH"],
      HOME: temp("launch-home"),
      TMPDIR: Os.tmpdir(),
      SMITHERS_CI_STATE_DIR: temp("launch-state"),
      VIBELANG_CACHE_DIR: process.env["VIBELANG_CACHE_DIR"],
      NODE_COMPILE_CACHE: process.env["NODE_COMPILE_CACHE"]
    },
    input: "",
    encoding: "utf8",
    // The first spawn compiles the checkout's sources cold.
    timeout: 240_000
  })
  return { code: result.status, stdout: result.stdout, stderr: result.stderr }
}

describe("routing between the factory and the legacy commands", () => {
  it("keeps status ID, bare check and bare mcp on the legacy commands", () => {
    expect(isFactoryInvocation(["status"])).toBe(true)
    expect(isFactoryInvocation(["status", "--json", "--repo", "x"])).toBe(true)
    expect(isFactoryInvocation(["status", "0123456789abcdef0123456789abcdef"])).toBe(false)
    expect(isFactoryInvocation(["status", "abc", "--json"])).toBe(false)
    expect(isFactoryInvocation(["status", "--line", "main", "--state-dir", "/s"])).toBe(true)
    expect(isFactoryInvocation(["check"])).toBe(false)
    expect(isFactoryInvocation(["check", "--unsafe", "--json"])).toBe(true)
    expect(isFactoryInvocation(["mcp", "--allow-run"])).toBe(false)
    expect(isFactoryInvocation(["mcp", "--factory", "--allow-run"])).toBe(true)
    expect(isFactoryInvocation(["replay"])).toBe(false)
    expect(isFactoryInvocation([])).toBe(false)
    for (
      const verb of [
        "attach",
        "detach",
        "inspect",
        "queue",
        "verify",
        "repairs",
        "sync",
        "watch",
        "op",
        "settings",
        "hint",
        "cache"
      ]
    ) {
      expect([verb, isFactoryInvocation([verb])]).toEqual([verb, true])
    }
  })

  it("finds the verb after leading global flags, with and without an equals sign", () => {
    expect(isFactoryInvocation(["--json", "status"])).toBe(true)
    expect(isFactoryInvocation(["--repo", "orchard/press", "queue"])).toBe(true)
    expect(isFactoryInvocation(["--repo=orchard/press", "--json", "status"])).toBe(true)
    expect(isFactoryInvocation(["--line", "main", "--key", "k", "--rev", "3", "--state-dir", "/s", "sync"])).toBe(true)
    expect(isFactoryInvocation(["--line=main", "check", "--unsafe"])).toBe(true)
    expect(isFactoryInvocation(["--json", "mcp", "--factory"])).toBe(true)
    // A valued flag's value is never the verb, even when it names one.
    expect(isFactoryInvocation(["--repo", "queue"])).toBe(false)
    expect(isFactoryInvocation(["--line", "status", "inventory"])).toBe(false)
    // The legacy exceptions hold behind global flags.
    expect(isFactoryInvocation(["--json", "status", "0123456789abcdef0123456789abcdef"])).toBe(false)
    expect(isFactoryInvocation(["--repo=orchard/press", "status", "abc"])).toBe(false)
    expect(isFactoryInvocation(["--json", "check"])).toBe(false)
    expect(isFactoryInvocation(["--json", "mcp", "--allow-run"])).toBe(false)
    // Other leading flags and lone globals stay with the legacy commands.
    expect(isFactoryInvocation(["--help", "status"])).toBe(false)
    expect(isFactoryInvocation(["--json"])).toBe(false)
    expect(isFactoryInvocation(["--json", "inventory"])).toBe(false)
  })

  it("moves leading global flags after the verb's arguments and before --", () => {
    expect(normalizeArgs(["--json", "status", "abc"])).toEqual(["status", "abc", "--json"])
    expect(normalizeArgs(["--repo", "orchard/press", "--json", "queue", "--limit", "2"])).toEqual([
      "queue",
      "--limit",
      "2",
      "--repo",
      "orchard/press",
      "--json"
    ])
    expect(normalizeArgs(["--line=main", "sandbox", "exec", "--", "ls", "--json"])).toEqual([
      "sandbox",
      "exec",
      "--line=main",
      "--",
      "ls",
      "--json"
    ])
    expect(normalizeArgs(["status", "--json"])).toEqual(["status", "--json"])
    expect(normalizeArgs(["--json"])).toEqual(["--json"])
    expect(normalizeArgs(["--repo"])).toEqual(["--repo"])
    expect(normalizeArgs([])).toEqual([])
  })

  it("routes the launcher's global flags before the verb to the factory and keeps the legacy exceptions", () => {
    const { checkout } = harness()
    const factory = [
      ["--json", "status"],
      ["--repo", "orchard/press", "queue"],
      ["--repo=orchard/press", "--json", "status"]
    ]
    for (const args of factory) {
      const result = launch(checkout, ...args)
      expect([args, result.code, result.stdout + result.stderr]).toEqual([
        args,
        3,
        expect.stringContaining("This repository is not attached.")
      ])
      expect(result.stderr).not.toMatch(/Unrecognized flag|Unknown subcommand/)
      if (args.includes("--json")) expect(JSON.parse(result.stdout)).toMatchObject({ code: "missing" })
    }
    // `status ID` reaches the saved benchmarks, with `--json` moved after the ID.
    const saved = launch(checkout, "--json", "status", "0123456789abcdef0123456789abcdef")
    expect([saved.code, JSON.parse(saved.stderr)]).toEqual([2, { error: "No such benchmark in this checkout." }])
    // Bare `check` keeps the workspace check and its own help page.
    const check = launch(checkout, "--json", "check", "--help")
    expect([check.code, check.stdout]).toEqual([0, expect.stringContaining("smithers-ci check [--base REF]")])
    // Bare `mcp` keeps the code mode server, which takes only --allow-run.
    const mcp = launch(checkout, "--json", "mcp")
    expect([mcp.code, mcp.stdout + mcp.stderr]).toEqual([
      2,
      expect.stringContaining("Usage: smithers-ci mcp [--allow-run]")
    ])
    // Verb help is found behind global flags.
    const help = launch(checkout, "--repo", "orchard/press", "queue", "--help")
    expect([help.code, help.stdout]).toEqual([0, expect.stringContaining("smithers-ci queue [--after CURSOR]")])
  }, 600_000)
})

const repair = {
  id: "r7",
  epoch: 2,
  trigger: "failure",
  phase: "locked",
  base: null,
  oldTip: "d4".repeat(20),
  newTip: null,
  firstBad: null,
  retained: true,
  held: 0,
  trap: null,
  reason: "A5 fails",
  probes: { items: [], next: null, asOf: 0 },
  moves: { items: [], next: null, asOf: 0 }
} as const

const signal = {
  id: "sg1",
  at: "2026-01-01T00:00:00.000Z",
  epoch: 0,
  oid: "c3".repeat(20),
  decisionId: "d",
  source: "strict_bazel",
  severity: "catastrophic",
  kind: "cas_integrity_mismatch",
  target: "//:x",
  causeFingerprint: "f".repeat(64),
  detail: "d",
  repairId: "r1",
  quarantinedKeys: []
} as const

const silence = {
  id: "sil-019",
  source: "strict_bazel",
  allowedSeverity: "non_catastrophic",
  kind: "recurring_benign_miss",
  targetPattern: "//packages/cli:version-stamp",
  causeFingerprint: "f".repeat(64),
  obligationScope: "o".repeat(64),
  rationale: "Intentional GIT_SHA banner stamp; inherent miss.",
  model: "m".repeat(64),
  distinctCommitsAtSilence: 6,
  suppressedInvestigations: 4,
  silencedAtOid: "a0".repeat(20),
  silencedAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  scopeDigest: "s".repeat(64),
  expiresAt: null,
  status: "active"
} as const

// Keep the real open and close path. Override individual replies that need an in-flight operation,
// a finite event stream or an error deliberately injected at a particular call.
const withReplies = async (
  replies: Partial<Host.LocalClient>,
  check: () => Promise<void>
) => {
  const real = Host.open
  const opened = vi.spyOn(Host, "open").mockImplementation(async (options) => ({ ...await real(options), ...replies }))
  try {
    await check()
  } finally {
    opened.mockRestore()
  }
}

describe("factory command replies", () => {
  it("prints each repair, signal, silence and event from the requested cursor", async () => {
    const { run } = harness()
    const at = "2026-01-01T00:00:00.000Z"
    const page = <A>(item: A) => ({ items: [item], next: null, asOf: 4 })
    await withReplies({
      repair: async ({ id }) => ({ ...repair, id }),
      repairs: async () => page(repair),
      cacheSignals: async () => page(signal),
      cacheSilences: async () => page(silence),
      watch: async function*({ after }) {
        expect(after).toBe(2)
        for (const seq of [3, 4]) {
          yield {
            v: 1,
            id: String(seq),
            repo: "press",
            line: "main",
            seq,
            rev: 1,
            epoch: 0,
            at,
            type: "attached",
            data: {}
          }
        }
      }
    }, async () => {
      expect((await run(["repairs", "r8"])).stdout).toBe(repairText({ ...repair, id: "r8" }) + "\n")
      expect((await run(["repairs"])).stdout).toBe(repairText(repair) + "\n")
      expect((await run(["cache", "signals", "--source", "classifier", "--severity", "non_catastrophic"])).stdout)
        .toBe(signalText(signal) + "\n")
      expect((await run(["cache", "silences"])).stdout).toContain(silenceText(silence))
      expect(await run(["watch", "--after", "2"])).toMatchObject({
        code: 0,
        stdout: `3  ${at}  attached\n4  ${at}  attached\n`
      })
    })
  })

  it("requires a proof of the exact revision and temperature requested, even when an operation is done", async () => {
    const { checkout, run } = harness()
    const oid = gitIn(checkout, "rev-parse", "HEAD")
    const other = "a1".repeat(20)
    const operation: Operation = {
      id: "op_1",
      key: "k",
      rev: 1,
      seq: 1,
      oid,
      state: "done",
      issue: null,
      proof: null,
      repair: null
    }
    const proof = {
      id: "p",
      epoch: 0,
      plan: "plan",
      verifiedAt: "2026-01-01T00:00:00.000Z",
      cold: false,
      oid,
      counts: { required: 1, passedFresh: 1, reused: 0, failed: 0, incomplete: 0 }
    }
    let settled = operation
    await withReplies({
      verify: async (input) => ({ ...operation, oid: input.oid }),
      operation: async () => settled
    }, async () => {
      const verify = (...args: Array<string>) => run(["verify", "--rev", "1", ...args])
      expect((await verify()).code).toBe(1)
      settled = { ...operation, proof: { ...proof, oid: other } }
      expect((await verify(oid)).code).toBe(1)
      settled = { ...operation, proof }
      expect((await verify(oid, "--cold")).code).toBe(1)
      expect((await verify(oid)).code).toBe(0)
      settled = { ...operation, state: "failed" }
      expect((await verify(oid)).code).toBe(1)
      for (const state of ["running", "accepted"] as const) {
        settled = { ...operation, state }
        expect(await run(["op", operation.id])).toMatchObject({ code: 0, stdout: expect.stringContaining(state) })
      }
    })
  })

  it("propagates a settings defect to the caller and keeps its details out of the MCP reply", async () => {
    const { run } = harness()
    const failure = new TypeError("unexpected failure")
    const fail = async (): Promise<never> => {
      throw failure
    }
    await withReplies({ settings: fail, status: fail }, async () => {
      await expect(run(["sync"])).rejects.toBe(failure)
      const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ci_status", arguments: {} } }
      const response = await run(["mcp", "--factory"], [JSON.stringify(request) + "\n"])
      expect(response.code).toBe(0)
      expect(response.json()).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal error" } })
      expect(response.stdout).not.toContain(failure.message)
    })
  })

  it("reports an empty checkout and invalid input before scheduling work", async () => {
    const { checkout, run } = harness()
    gitIn(checkout, "symbolic-ref", "HEAD", "refs/heads/unborn")
    expect(await run(["verify"])).toMatchObject({ code: 2, stderr: "smithers-ci: The checkout has no commits.\n" })
    expect((await run(["inspect", "--after", "0"])).code).toBe(3)
    expect((await run(["attach", "--history", "invalid"])).code).toBe(2)
    expect((await run(["unknown"])).code).toBe(2)
  })
})

describe("the factory verbs", () => {
  it("attach, read and change a line, with the exit codes of the command contract", async () => {
    const { checkout, run } = harness()
    expect(await run(["status"])).toMatchObject({ code: 3, stderr: expect.stringContaining("not attached") })
    expect((await run(["status", "--json"])).json()).toMatchObject({ code: "missing" })
    const attached = await run(["attach", "--history", "all", "--key", "attach-1"])
    expect(attached).toMatchObject({ code: 0 })
    expect(attached.stdout).toMatch(/^Attached \(op_[0-9a-f]{8}_1 · done\) · [0-9a-f]{8}\n$/)
    expect((await run(["attach", "--history", "5", "--json"])).json()).toMatchObject({ state: "done" })
    const head = gitIn(checkout, "rev-parse", "HEAD")

    const status = await run(["status"])
    expect(status.stdout).toContain(`Unsafe head   ${head.slice(0, 8)}  speculative · integrated`)
    expect(status.stdout).toContain("Pace          confidence=99.00%")
    // An attached line may still have no integrated head. Inspect must resolve the checkout's HEAD.
    const snapshot = (await run(["status", "--json"])).json()
    await withReplies({ status: async () => ({ ...snapshot, unsafeHead: null }) }, async () => {
      const local = await run(["inspect", "--after", "o0"])
      expect(local.code).toBe(0)
      expect(local.stdout).toContain(head.slice(0, 8))
    })

    for (const target of [[], ["HEAD"], [head.slice(0, 7)], [head]]) {
      const inspected = await run(["inspect", ...target, "--limit", "10"])
      expect([target, inspected.code]).toEqual([target, 0])
      expect(inspected.stdout).toContain(`${head.slice(0, 8)} · epoch 0 · not_requested`)
    }
    expect(await run(["inspect", "nope"])).toMatchObject({ code: 2, stderr: "smithers-ci: Unknown revision nope.\n" })
    expect((await run(["inspect", "HEAD", "--epoch", "3", "--json"])).json()).toMatchObject({ code: "missing" })
    expect(await run(["inspect", "--epoch", "x"])).toMatchObject({ code: 2 })
    expect(await run(["inspect", "--after"])).toMatchObject({
      code: 2,
      stderr: "smithers-ci: --after needs a value.\n"
    })

    expect((await run(["settings"])).stdout).toContain("Confidence      99.00%")
    const saved = await run([
      "settings",
      "set",
      "--confidence=95",
      "--budget-minutes",
      "none",
      "--context",
      "on",
      "--cold-hours",
      "12"
    ])
    expect(saved).toMatchObject({ code: 0, stdout: expect.stringContaining("Saved (op_") })
    expect((await run(["settings", "--json"])).json()).toMatchObject({
      confidenceBps: 9500,
      budgetMinutes: null,
      context: true,
      coldHours: 12,
      rev: 1
    })
    expect(await run(["settings", "set", "--confidence", "89.99"])).toMatchObject({ code: 2 })
    expect(
      await run([
        "settings",
        "set",
        "--budget-minutes",
        "60",
        "--throughput",
        "throughput",
        "--ultra",
        "off",
        "--settlement",
        "paused",
        "--context",
        "off"
      ])
    )
      .toMatchObject({ code: 0 })
    expect(await run(["settings", "set"])).toMatchObject({ code: 2 })
    expect(await run(["settings", "set", "--context", "maybe", "--cold-hours", "x"])).toMatchObject({ code: 2 })
    expect(await run(["settings", "set", "--ultra", "off", "--rev", "0"])).toMatchObject({
      code: 4,
      stderr: expect.stringContaining("advanced to revision 2")
    })

    expect(await run(["settings", "set", "--budget-minutes", "lots"])).toMatchObject({ code: 2 })
    expect(await run(["hint", "--stdin"], ["Tests need ", new TextEncoder().encode("a database.\n")])).toMatchObject({
      code: 0
    })
    expect((await run(["settings", "--json"])).json()).toMatchObject({ hasHint: true })
    expect(await run(["hint", "--clear"])).toMatchObject({ code: 0 })
    expect(await run(["hint"])).toMatchObject({ code: 2 })

    expect((await run(["queue"])).stdout).toBe("The queue is empty.\n")
    expect((await run(["queue", "--after", "o0", "--limit", "5", "--json"])).json()).toMatchObject({ items: [] })
    expect(await run(["queue", "add", "41", "--source", head])).toMatchObject({ code: 3 })
    expect(await run(["queue", "withdraw", "41", "--source", head])).toMatchObject({ code: 3 })
    expect(await run(["queue", "add", "x"])).toMatchObject({ code: 2 })
    expect((await run(["repairs"])).stdout).toBe("No repairs.\n")
    expect((await run(["repairs", "--after", "o0", "--limit", "1", "--json"])).json()).toMatchObject({ items: [] })
    expect(await run(["repairs", "r7"])).toMatchObject({ code: 3 })
    expect(await run(["repairs", "retry", "r7"])).toMatchObject({ code: 3 })
    expect(await run(["repairs", "retry"])).toMatchObject({ code: 2 })

    expect((await run(["cache", "signals"])).stdout).toBe("No cache signals.\n")
    expect((await run(["cache", "signals", "--source", "strict_bazel", "--severity", "catastrophic", "--json"])).json())
      .toMatchObject({ items: [] })
    expect(await run(["cache", "signals", "--source", "x"])).toMatchObject({ code: 2 })
    expect(await run(["cache", "signals", "--severity", "x"])).toMatchObject({ code: 2 })
    expect((await run(["cache", "silences", "--all"])).stdout).toBe("No model-driven silences.\n")
    expect(await run(["cache", "unsilence", "sil-1", "--reason", "look again"])).toMatchObject({ code: 3 })
    expect(await run(["cache", "unsilence", "sil-1"])).toMatchObject({ code: 2 })
    expect(await run(["cache"])).toMatchObject({ code: 2 })

    const attachedId = /\((op_[0-9a-f]{8}_1) ·/.exec(attached.stdout)![1]!
    expect((await run(["op", attachedId])).stdout).toMatch(/^Operation \(op_[0-9a-f]{8}_1 · done\)/)
    expect((await run(["op", "--key", "attach-1", "--json"])).json()).toMatchObject({ id: attachedId })
    expect(await run(["op"])).toMatchObject({ code: 2 })
    expect(await run(["op", "op_999"])).toMatchObject({ code: 3 })

    const watched = await run(["watch", "--after", "0", "--once"])
    expect(watched.stdout).toMatch(/^1 {2}\d{4}-\d\d-\d\dT[\d:.]+Z {2}/)
    expect((await run(["watch", "--once"])).stdout).toBe("No new events.\n")

    const live = commit(checkout, "src/a.js", "export const a = 1\n")
    // A speculative check runs every check of HEAD for real, and moves no head.
    const checked = await run(["check", "--unsafe"])
    expect(checked).toMatchObject({ code: 0 })
    expect(checked.stdout).toContain(`Speculative check · ${live.slice(0, 8)} passed (never a safe proof)`)
    expect((await run(["status", "--json"])).json()).not.toMatchObject({ safeHead: { oid: live } })
    expect((await run(["sync", "--json"])).json()).toMatchObject({ state: "done", oid: live })
    // Smithers build runs the check cold and its proof promotes the head.
    const verified = await run(["verify", "HEAD", "--cold"])
    expect(verified).toMatchObject({ code: 0, stdout: expect.stringContaining("Cold verification (op_") })
    expect(verified.stdout).toContain(`· done) · ${live.slice(0, 8)} · verified · `)
    expect((await run(["status", "--json"])).json()).toMatchObject({ safeHead: { oid: live }, unsafeHead: live })

    expect(await run(["detach"])).toMatchObject({
      code: 0,
      stdout: expect.stringMatching(
        /^Detached \(op_[0-9a-f]{8}_\d+ · done\) · private receipts kept · 0 checkout files modified\n$/
      )
    })
    expect(await run(["sync"])).toMatchObject({ code: 3 })
    expect(await run(["watch", "--after", "x"])).toMatchObject({ code: 2 })
    expect(await run(["bogus"])).toMatchObject({ code: 2, stderr: "smithers-ci: Unknown command bogus.\n" })
    expect(await run(["attach", "--history", "some"])).toMatchObject({ code: 2 })
    expect(gitIn(checkout, "status", "--porcelain")).toBe("")
  })

  it("reports a speculative check honestly when nothing is integrated or the sync fails", async () => {
    const { checkout, run } = harness()
    expect(await run(["check", "--unsafe"])).toMatchObject({ code: 3 })
    expect(await run(["inspect"])).toMatchObject({ code: 3 })
    await run(["attach"])
    gitIn(checkout, "checkout", "-q", "--orphan", "rewritten")
    commit(checkout, "b.txt", "b\n")
    // The checkout is on another branch now; the line stays main.
    const blocked = await run(["check", "--unsafe", "--line", "main"])
    expect(blocked).toMatchObject({
      code: 3,
      stdout: expect.stringMatching(/Speculative check \(op_[0-9a-f]{8}_2 · blocked\)/)
    })
    Fs.rmSync(Path.join(checkout, ".git"), { recursive: true, force: true })
    expect(await run(["status"])).toMatchObject({ code: 4 })
  })

  it("refuses to open outside a checkout, and an unknown MCP grant", async () => {
    const { checkout, environment } = harness()
    const state = temp("flag-state")
    const flagged = await runFactory(["attach", "--state-dir", state], checkout, {
      PATH: environment.PATH,
      HOME: environment.HOME
    }, {
      stdout: { write: () => undefined },
      stderr: { write: () => undefined },
      stdin: lines()
    })
    expect(flagged).toBe(0)
    expect(Fs.existsSync(Path.join(state, "l2.sqlite"))).toBe(true)
    // A failure to write the answer is not hidden.
    await expect(runFactory(["settings", "--state-dir", state], checkout, environment, {
      stdout: {
        write: () => {
          throw new Error("closed pipe")
        }
      },
      stderr: { write: () => undefined },
      stdin: lines()
    })).rejects.toThrow("closed pipe")
    let stderr = ""
    const io = {
      stdout: { write: () => undefined },
      stderr: { write: (text: string) => (stderr += text) },
      stdin: lines()
    }
    expect(await runFactory(["status"], temp("not-a-checkout"), environment, io)).toBe(4)
    expect(stderr).toMatch(/^smithers-ci: /)
    // Without a state override an explicit repository still cannot turn an arbitrary directory into a checkout.
    const defaults = { PATH: environment.PATH, HOME: environment.HOME }
    expect(await runFactory(["status", "--repo", "press"], temp("no-checkout"), defaults, io)).toBe(4)
    expect(await runFactory(["mcp", "--factory", "--allow-root"], temp("x"), environment, io)).toBe(2)
    expect(stderr).toContain("unknown grant --allow-root")
  })

  it("serves the factory MCP server on the given streams with the asked grants", async () => {
    const { checkout, environment, run } = harness()
    await run(["attach"])
    let stdout = ""
    const code = await runFactory(["mcp", "--factory", "--allow-run"], checkout, environment, {
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: () => undefined },
      stdin: lines(
        `${
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ci_status", arguments: {} } })
        }\n`,
        `${
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "ci_operation", arguments: { id: "op_9" } }
          })
        }\n`
      )
    }, "1.2.3")
    expect(code).toBe(0)
    const [status, missing] = stdout.trim().split("\n").map((line) => JSON.parse(line))
    expect(status.result.structuredContent).toMatchObject({ scopes: ["read", "run"] })
    expect(JSON.parse(missing.result.content[0].text)).toMatchObject({ code: "missing" })
  })
})

describe("the factory's words", () => {
  const counts = { required: 3, passedFresh: 1, reused: 1, failed: 0, incomplete: 1 }
  it("shows honest counts, short revisions and every record kind", () => {
    expect(short(null)).toBe("none")
    expect(short("abcdef0123456789")).toBe("abcdef01")
    expect(countsText(counts)).toBe("1 passed fresh · 1 reused · 0 failed · 1 incomplete")
    const status = {
      version: 1 as const,
      repo: "orchard",
      line: "main",
      rev: 7,
      seq: 9,
      epoch: 2,
      scopes: ["read" as const],
      phase: "repairing" as const,
      sync: { done: 4, total: null, boundary: null, gap: 0 },
      unsafeHead: "d4".repeat(20),
      safeHead: {
        id: "p",
        oid: "a0".repeat(20),
        epoch: 2,
        plan: "c".repeat(64),
        verifiedAt: "2026-01-01T00:00:00.000Z",
        cold: true,
        counts
      },
      github: {
        state: "waiting" as const,
        actual: "a0".repeat(20),
        target: "d4".repeat(20),
        observedAt: null,
        reason: null
      },
      lock: { repair: "r7", held: 2, since: "2026-01-01T00:00:00.000Z" },
      pace: {
        state: "active" as const,
        reason: "Active",
        usedMs: 0,
        reservedMs: 0,
        budgetMinutes: 60,
        ready: 8,
        confidenceBps: 9900,
        effectiveBps: 9900,
        support: 312,
        supportRequired: 268,
        model: null,
        nextAudit: null
      },
      cacheHealth: {
        bazelHitRateBps: 9410,
        catastrophic24h: 0,
        agentFixes24h: 1,
        activeSilences: 2,
        pendingInvestigations: 0
      },
      blockers: [{ code: "runner", message: "No macOS runner.", remedy: "Add one." }],
      updatedAt: "2026-01-01T00:00:00.000Z"
    }
    const text = statusText(status)
    expect(text).toContain(
      "Safe head     a0a0a0a0  verified · 1 passed fresh · 1 reused · 0 failed · 1 incomplete · cold"
    )
    expect(text).toContain("GitHub        a0a0a0a0  waiting")
    expect(text).toContain("HEAD lock     locked · repair r7 · 2 held")
    expect(text).toContain("Sync          4 commits")
    expect(text).toContain("94.1% Bazel hit")
    expect(text).toContain("Blocked       No macOS runner. Add one.")
    expect(statusText({ ...status, unsafeHead: null, safeHead: { ...status.safeHead, cold: false } })).toContain(
      "nothing integrated yet"
    )
    const decision = {
      id: "d",
      stepId: "s",
      epoch: 0,
      at: "2026-01-01T00:00:00.000Z",
      kind: "unrun_ultra" as const,
      model: "m".repeat(64),
      why: "UNRUN",
      group: {
        id: "g",
        tip: "d4".repeat(20),
        at: "2026-01-01T00:00:00.000Z",
        width: 2,
        depth: 1,
        upperRiskPpm: 0,
        review: "allow" as const,
        reason: "r",
        estimatedMs: 0,
        model: "m".repeat(64)
      }
    }
    expect(
      revisionText({
        oid: "d4".repeat(20),
        epoch: 2,
        stepId: "s",
        parents: [],
        originalDecision: { ...decision, kind: "full_only", reason: "ordinary", why: "All checks run early" } as never,
        verification: "failed",
        proof: null,
        includedIn: null,
        counts,
        checks: { items: [], next: null, asOf: 0 },
        blockers: [{ code: "runner", message: "No macOS runner.", remedy: "Add one." }],
        repair: null,
        replacement: null,
        reproduceCmd: "smithers-ci verify d4 --wait"
      })
    ).toContain("  Blocked  No macOS runner. Add one.")
    const item = (commits: number, state: "ready" | "held") => ({
      pr: 41,
      source: "b1".repeat(20),
      commits: Array.from({ length: commits }, () => "b1".repeat(20)),
      tip: null,
      position: 1,
      state,
      decision: commits === 2 ? decision : null,
      verification: "pending" as const,
      replacement: null
    })
    expect(queueText({ items: [item(2, "ready"), item(1, "held")], next: null, asOf: 0 })).toBe(
      "  #41  b1b1b1b1 (2 commits)  UNRUN · Ultra-Fast Mode\n  #41  b1b1b1b1 (1 commit)  held"
    )
    expect(
      repairText(repair)
    ).toBe("  r7  failure · locked · d4d4d4d4 → none · A5 fails")
    expect(
      signalText(signal)
    ).toBe("  sg1  [strict_bazel]  catastrophic · cas_integrity_mismatch · //:x · c3c3c3c3")
    expect(
      silenceText(silence)
    ).toContain(`override:  smithers-ci cache unsilence sil-019 --reason "..."`)
  })
})
