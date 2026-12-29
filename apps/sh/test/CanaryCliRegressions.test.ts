import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildSlackPayload } from "../src/canary/alerts.ts"
import { parseCliArgs, runCli } from "../src/canary/cli.ts"
import type * as Runner from "../src/canary/runner.ts"
import { runCanarySuite } from "../src/canary/runner.ts"
import type { CanaryReport } from "../src/canary/types.ts"

vi.mock("../src/canary/runner.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Runner>()),
  runCanarySuite: vi.fn(),
}))

const report = (index: number, ok: boolean): CanaryReport => {
  const timestampMs = Date.UTC(2026, 0, 1) + index * 300_000
  const at = new Date(timestampMs).toISOString()
  const failed = ok ? 0 : 1
  return {
    schemaVersion: 1,
    runId: `run-${index}`,
    startedAt: at,
    finishedAt: at,
    timestampMs,
    durationMs: 1,
    vantage: "test",
    overall: ok ? "green" : "red",
    counts: { total: 1, passed: 1 - failed, failed, criticalFailed: failed, slaBreached: 0, timedOut: 0 },
    probes: [{
      id: "homepage:sh",
      name: "Homepage",
      group: "homepage",
      url: "https://example.test/",
      critical: true,
      ok,
      status: ok ? 200 : 500,
      durationMs: 1,
      slaMs: 1_000,
      slaBreached: false,
      timedOut: false,
      ...(ok ? {} : { failureKind: "http_status" as const, error: "HTTP 500" }),
    }],
  }
}

let dir = ""

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "canary-cli-"))
  vi.stubEnv("GITHUB_STEP_SUMMARY", "")
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it("runs when invoked through a symlinked checkout", () => {
  const link = join(dir, "sh")
  symlinkSync(fileURLToPath(new URL("..", import.meta.url)), link, "dir")
  const result = spawnSync(process.execPath, [join(link, "src/canary/cli.ts"), "--help"], { encoding: "utf8" })
  expect(result.status).toBe(0)
  expect(result.stdout).toContain("Usage: node apps/sh/src/canary/cli.ts")
})

it("explains a nonzero exit caused by alerts queued without --notify", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {})
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
  const stateFile = join(dir, "state.sqlite")
  let code = 0
  for (const [index, ok] of [false, false, true, true].entries()) {
    vi.mocked(runCanarySuite).mockResolvedValueOnce(report(index, ok))
    stderr.mockClear()
    code = await runCli(["--state-file", stateFile])
  }
  expect(code).toBe(1)
  expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/pending delivery.*--notify/))
})

it("releases its lock when the state database cannot be opened", async () => {
  const stateFile = join(dir, "state-directory")
  mkdirSync(stateFile)
  vi.mocked(runCanarySuite).mockResolvedValueOnce(report(0, true))
  await expect(runCli(["--state-file", stateFile])).rejects.toThrow()
  expect(existsSync(`${stateFile}.lock`)).toBe(false)
})

it("rejects options without a value", () => {
  const cases: ReadonlyArray<ReadonlyArray<string>> = [
    ["--state-file"],
    ["--out", "--json"],
    ["--markdown"],
    ["--group"],
    ["--probe", "--no-tls"],
    ["--vantage"],
  ]
  for (const argv of cases) {
    expect(() => parseCliArgs(argv), argv.join(" ")).toThrow(`${argv[0]} requires a value`)
  }
})

it("escapes Slack control characters in diagnostics", () => {
  const failing = report(0, false)
  const payload = buildSlackPayload({
    alertId: "alert-1",
    at: failing.timestampMs,
    vantage: failing.vantage,
    overall: "red",
    kind: "degraded",
    summary: "failed",
    counts: failing.counts,
    transitions: [{
      probeId: "homepage:sh",
      probeName: "Homepage",
      group: "homepage",
      url: "https://example.test/",
      kind: "green_to_red",
      previousStatus: "healthy",
      nextStatus: "failing",
      consecutiveFailures: 2,
      durationMs: 1,
      status: 200,
      error: "Missing <title>Smithers & CI",
    }],
  }, failing)
  expect(payload.text).toContain("Missing &lt;title&gt;Smithers &amp; CI")
  expect(payload.text).not.toContain("<title>")
})
