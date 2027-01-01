/**
 * The factory end to end through the real `bin/smithers-ci.mjs` in a temporary Git repository: attach, status,
 * settings, cache signals, a speculative check, a verification that promotes the safe head and detach, with the
 * checkout byte-for-byte untouched; a local line that recovers from a batched red commit and a later red commit
 * without wedging; the legacy
 * `status <32-hex-id>` route; the factory MCP server over real stdio pipes; and the eval runner's exit codes.
 */

import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import * as Fs from "node:fs"
import { createRequire } from "node:module"
import * as Os from "node:os"
import * as Path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const bin = fileURLToPath(new URL("../../bin/smithers-ci.mjs", import.meta.url))
const evalRunner = fileURLToPath(new URL("../../scripts/chain-eval.mjs", import.meta.url))
const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url))

/** The MCP SDK this repository installs, resolved where a workspace app depends on it (as test/api/McpSdk.test.ts). */
const sdk = createRequire(Path.join(repoRoot, "apps", "debugger", "package.json"))
const load = async <A>(path: string): Promise<A> => (await import(pathToFileURL(sdk.resolve(path)).href)) as A
const { ListToolsResultSchema } = await load<{
  readonly ListToolsResultSchema: {
    readonly parse: (value: unknown) => { readonly tools: ReadonlyArray<{ name: string }> }
  }
}>("@modelcontextprotocol/sdk/types.js")
interface SdkClient {
  connect(transport: unknown): Promise<void>
  listTools(): Promise<{ tools: ReadonlyArray<{ name: string }>; nextCursor?: string }>
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<{
    isError?: boolean
    structuredContent?: Record<string, unknown>
    content: ReadonlyArray<{ type: string; text: string }>
  }>
  getServerVersion(): { name: string; version: string } | undefined
  close(): Promise<void>
}
const { Client } = await load<{ readonly Client: new(info: { name: string; version: string }) => SdkClient }>(
  "@modelcontextprotocol/sdk/client/index.js"
)
const { StdioClientTransport } = await load<{
  readonly StdioClientTransport: new(options: {
    command: string
    args: ReadonlyArray<string>
    cwd: string
    env: Record<string, string>
    stderr?: "pipe" | "inherit" | "ignore"
  }) => { readonly pid: number | null }
}>("@modelcontextprotocol/sdk/client/stdio.js")

const temp = (prefix: string): string => Fs.realpathSync(Fs.mkdtempSync(Path.join(Os.tmpdir(), `${prefix}-`)))

const gitEnv = (home: string) => ({
  PATH: String(process.env["PATH"]),
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Ada",
  GIT_AUTHOR_EMAIL: "ada@example.invalid",
  GIT_COMMITTER_NAME: "Ada",
  GIT_COMMITTER_EMAIL: "ada@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z"
})

/** Every file under `root`, `.git` included: its kind, mode and content digest. */
const snapshot = (root: string): ReadonlyMap<string, string> => {
  const out = new Map<string, string>()
  const walk = (directory: string) => {
    for (const name of Fs.readdirSync(directory).sort()) {
      const path = Path.join(directory, name)
      const stat = Fs.lstatSync(path)
      const key = Path.relative(root, path)
      if (stat.isSymbolicLink()) out.set(key, `link:${Fs.readlinkSync(path)}`)
      else if (stat.isDirectory()) {
        out.set(key, `dir:${stat.mode}`)
        walk(path)
      } else {
        out.set(key, `file:${stat.mode}:${createHash("sha256").update(Fs.readFileSync(path)).digest("hex")}`)
      }
    }
  }
  walk(root)
  return out
}

let home: string
let checkout: string
let env: Record<string, string>

const cli = (...args: Array<string>) => {
  const ran = spawnSync(process.execPath, [bin, ...args], { cwd: checkout, env, encoding: "utf8", timeout: 120_000 })
  return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr }
}
/** A `--json` command's last line of standard output; one that printed none fails with what it did print. */
const json = (...args: Array<string>) => {
  const ran = cli(...args, "--json")
  const last = ran.stdout.trim().split("\n").at(-1)!
  if (last === "") throw new Error(`${args.join(" ")} exited ${ran.code} with no JSON: ${ran.stderr}`)
  return { code: ran.code, value: JSON.parse(last) as Record<string, unknown> }
}

const runner = process.platform === "darwin"
  ? "macos-latest"
  : process.platform === "win32"
  ? "windows-latest"
  : "ubuntu-latest"

beforeAll(() => {
  home = temp("factory-home")
  Fs.chmodSync(home, 0o700)
  checkout = Path.join(temp("factory-checkout"), "orchard")
  Fs.mkdirSync(checkout)
  const git = (...args: Array<string>) => execFileSync("git", args, { cwd: checkout, env: gitEnv(home) })
  git("init", "-q", "-b", "main")
  Fs.writeFileSync(
    Path.join(checkout, "package.json"),
    JSON.stringify({ name: "orchard", scripts: { test: "node -e 0" } })
  )
  Fs.mkdirSync(Path.join(checkout, ".github", "workflows"), { recursive: true })
  Fs.writeFileSync(
    Path.join(checkout, ".github", "workflows", "ci.yml"),
    // The job runs on this host's operating system; a job for another one is blocked, never run here.
    `on: push\njobs:\n  test:\n    runs-on: ${runner}\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm test\n`
  )
  git("add", ".")
  git("commit", "-q", "-m", "first")
  Fs.writeFileSync(Path.join(checkout, "src.js"), "export const a = 1\n")
  git("add", ".")
  git("commit", "-q", "-m", "second")
  // An untracked and an ignored file the factory must leave alone.
  Fs.writeFileSync(Path.join(checkout, ".gitignore"), "ignored.txt\n")
  Fs.writeFileSync(Path.join(checkout, "ignored.txt"), "private\n")
  Fs.writeFileSync(Path.join(checkout, "scratch.txt"), "work in progress\n")
  // Only these variables reach the program: no system Git configuration, no state outside this run's home.
  env = {
    PATH: String(process.env["PATH"]),
    HOME: home,
    XDG_STATE_HOME: Path.join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1"
  }
})

afterAll(() => {
  Fs.rmSync(home, { recursive: true, force: true })
  Fs.rmSync(Path.dirname(checkout), { recursive: true, force: true })
})

describe("P01 P02 the factory CLI leaves the checkout untouched", () => {
  it("opens the local line for status without loading job execution or repository analysis", () => {
    // Observe a real process. A time budget alone cannot detect an eager import on a fast runner.
    const receipt = Path.join(home, "status-imports.json")
    const probe = `
      import { registerHooks } from "node:module"
      import { writeFileSync } from "node:fs"
      const loaded = new Set()
      registerHooks({ load(url, context, next) {
        const result = next(url, context)
        if (url.startsWith("file:")) loaded.add(new URL(url).pathname)
        return result
      } })
      process.on("exit", () => writeFileSync(${JSON.stringify(receipt)}, JSON.stringify([...loaded])))
    `
    const result = spawnSync(process.execPath, [
      "--import",
      "data:text/javascript," + encodeURIComponent(probe),
      bin,
      "status",
      "--state-dir",
      Path.join(home, "status-only")
    ], { cwd: checkout, env, encoding: "utf8", timeout: 120_000 })
    expect(result.status, result.stderr).toBe(3)
    expect(result.stderr).toContain("This repository is not attached.")
    const loaded = JSON.parse(Fs.readFileSync(receipt, "utf8")) as Array<string>
    expect(loaded.some((path) => path.endsWith("/api/LocalHost.ts"))).toBe(true)
    expect(loaded.filter((path) => /\/(?:api\/Local(?:Work|Runtime)|adapters\/Observation)\.ts$/.test(path))).toEqual(
      []
    )
  })

  it("attaches, reads, checks speculatively, verifies and detaches without changing one checkout byte", () => {
    const before = snapshot(checkout)
    const unattached = cli("status")
    expect(unattached.code).toBe(3)
    expect(unattached.stderr).toContain("This repository is not attached.")

    const attached = json("attach")
    expect(attached.code).toBe(0)
    expect(attached.value).toMatchObject({ id: expect.stringMatching(/^op_[0-9a-f]{8}_1$/), state: "done" })
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim()
    expect(attached.value["oid"]).toBe(head)

    const status = json("status")
    expect(status.code).toBe(0)
    expect(status.value).toMatchObject({
      version: 1,
      repo: "orchard",
      line: "main",
      phase: "live",
      unsafeHead: head,
      safeHead: null,
      sync: { done: 2, total: 2, gap: 0 },
      github: { state: "local" },
      blockers: []
    })
    const human = cli("status")
    expect(human.stdout).toContain(`Unsafe head   ${head.slice(0, 8)}  speculative · integrated`)
    expect(human.stdout).toContain("Safe head     none      not verified yet")
    expect(human.stdout).toContain("GitHub        local only (no GitHub writes)")

    const settings = json("settings")
    expect(settings.value).toMatchObject({ confidenceBps: 9900, budgetMinutes: null, throughput: "balanced", rev: 0 })
    expect(cli("settings").stdout).toContain("Confidence      99.00%")

    const signals = json("cache", "signals")
    expect(signals).toEqual({ code: 0, value: { items: [], next: null, asOf: expect.any(Number) } })

    // A speculative check is one real attempt: every check of HEAD runs and leaves its receipt, and no head moves.
    const check = json("check", "--unsafe")
    expect(check.code).toBe(0)
    expect(check.value).toMatchObject({
      operation: { state: "done", oid: head, proof: { oid: head, counts: { required: 2, passedFresh: 2 } } },
      revision: { oid: head }
    })
    const attempted = json("inspect", "HEAD").value
    const receipts = (attempted["checks"] as { items: ReadonlyArray<Record<string, unknown>> }).items
    expect(receipts.length).toBeGreaterThan(0)
    for (const item of receipts) {
      expect(item["attempts"]).toEqual(expect.arrayContaining([expect.objectContaining({ status: "pass" })]))
    }
    expect(json("status").value).toMatchObject({ unsafeHead: head, safeHead: null })
    expect(cli("check", "--unsafe").stdout).toContain("(never a safe proof)")

    // A repeated attach keeps one attachment: the same line, the same operations and no new steps.
    expect(json("attach").value).toMatchObject({ state: "done", oid: head })
    expect(json("status").value).toMatchObject({ sync: { done: 2, total: 2 }, unsafeHead: head })

    // Smithers build runs both checks (the workflow step and the test script) in a private checkout, and its proof
    // promotes the unsafe head to the safe head.
    const verified = json("verify", "HEAD")
    expect(verified.code).toBe(0)
    expect(verified.value).toMatchObject({ state: "done", oid: head, issue: null })
    expect(verified.value["proof"]).toMatchObject({ oid: head, counts: { required: 2, passedFresh: 2, incomplete: 0 } })
    expect(json("status").value).toMatchObject({ unsafeHead: head, safeHead: { oid: head } })
    expect(cli("status").stdout).not.toContain("not verified yet")

    // A verified revision satisfies its own inspect contract: every fresh check shows its passing attempt.
    const inspected = json("inspect", "HEAD")
    expect(inspected.code).toBe(0)
    expect(inspected.value).toMatchObject({ oid: head, verification: "verified", proof: { oid: head } })
    const checks = (inspected.value["checks"] as { items: ReadonlyArray<Record<string, unknown>> }).items
    expect(checks.length).toBeGreaterThan(0)
    for (const item of checks) {
      expect(item["status"]).toBe("passed_fresh")
      expect(item["attempts"]).toEqual(expect.arrayContaining([expect.objectContaining({ status: "pass" })]))
    }

    // A cold verification of the safe head runs again, fresh, and answers with a cold proof of that revision.
    const cold = json("verify", "HEAD", "--cold")
    expect(cold.code).toBe(0)
    expect(cold.value).toMatchObject({ state: "done", oid: head, proof: { oid: head, cold: true } })
    expect((cold.value["proof"] as { counts: { passedFresh: number } }).counts.passedFresh).toBe(2)

    // An explicit older revision, planned over an older graph than the tip's, is verified itself under its own graph,
    // never answered with the tip's proof; the safe head never moves back.
    const first = execFileSync("git", ["rev-parse", "HEAD~1"], { cwd: checkout, encoding: "utf8" }).trim()
    const older = json("verify", first)
    expect(older.code).toBe(0)
    expect(older.value).toMatchObject({ state: "done", oid: first, proof: { oid: first } })
    expect(json("status").value).toMatchObject({ safeHead: { oid: head } })
    const unknown = json("verify", "0".repeat(40))
    expect(unknown.code).toBe(3)
    expect(unknown.value).toMatchObject({ state: "blocked", proof: null, issue: { code: "unknown_revision" } })

    const detached = json("detach")
    expect(detached.code).toBe(0)
    expect(detached.value).toMatchObject({ state: "done" })
    expect(json("status").value).toMatchObject({ phase: "detached" })
    expect(cli("sync").code).toBe(3)

    const after = snapshot(checkout)
    expect([...after.entries()].filter(([path, digest]) => before.get(path) !== digest)).toEqual([])
    expect([...before.keys()].filter((path) => !after.has(path))).toEqual([])
    expect(Fs.readdirSync(Path.join(home, "state", "smithers-ci", "factory"))).toHaveLength(1)
  })

  it("still sends status <32-hex-id> to the saved benchmarks", () => {
    const legacy = cli("status", "0123456789abcdef0123456789abcdef", "--json")
    // The saved-benchmark command answers on standard error; the factory never says "benchmark".
    expect(legacy).toEqual({
      code: 2,
      stdout: "",
      stderr: `${JSON.stringify({ error: "No such benchmark in this checkout." })}\n`
    })
  })
})

describe("P05 P18 a local line recovers from red commits without wedging", () => {
  it("drops a batched culprit, rejoins the branch at its fix, and drops then rejoins a later culprit", () => {
    const root = temp("factory-wedge")
    const repo = Path.join(root, "grove")
    Fs.mkdirSync(repo)
    const git = (...args: Array<string>) =>
      execFileSync("git", args, { cwd: repo, env: gitEnv(home), encoding: "utf8" }).trim()
    const run = (...args: Array<string>) => {
      const ran = spawnSync(process.execPath, [bin, ...args, "--json"], {
        cwd: repo,
        env,
        encoding: "utf8",
        timeout: 240_000
      })
      const last = ran.stdout.trim().split("\n").at(-1)!
      if (last === "") throw new Error(`${args.join(" ")} exited ${ran.status} with no JSON: ${ran.stderr}`)
      return { code: ran.status, value: JSON.parse(last) as Record<string, unknown> }
    }
    const commit = (file: string, text: string, message: string) => {
      Fs.writeFileSync(Path.join(repo, file), text)
      git("add", ".")
      git("commit", "-q", "-m", message)
      return git("rev-parse", "HEAD")
    }
    git("init", "-q", "-b", "main")
    Fs.writeFileSync(
      Path.join(repo, "package.json"),
      JSON.stringify({ name: "grove", scripts: { test: "node check.js" } })
    )
    Fs.writeFileSync(
      Path.join(repo, "check.js"),
      "const fs = require('node:fs')\nprocess.exit(fs.readFileSync('state.txt', 'utf8').trim() === 'red' ? 1 : 0)\n"
    )
    const a0 = commit("state.txt", "green\n", "A0")
    const healthy = (expected: string) =>
      expect(run("status").value).toMatchObject({ phase: "live", unsafeHead: expected, blockers: [] })

    // 1. A0 is green and verified.
    expect(run("attach").value).toMatchObject({ state: "done", oid: a0 })
    expect(run("verify", "HEAD")).toMatchObject({ code: 0, value: { state: "done", oid: a0, proof: { oid: a0 } } })

    // 2. A1 turns the check red and A2 is benign; both arrive in one verification. The red is reported as a failed
    //    check, never an infrastructure failure, and its repair drops exactly A1.
    const a1 = commit("state.txt", "red\n", "A1")
    const a2 = commit("notes.txt", "benign\n", "A2")
    const red = run("verify", "HEAD")
    expect(red.code).toBe(1)
    expect(red.value).toMatchObject({ state: "failed", oid: a2, issue: { code: "failed_check" } })
    expect(String((red.value["issue"] as { message: string }).message)).toContain(a1.slice(0, 12))
    expect(red.value["repair"]).toEqual(expect.any(String))
    const dropped = run("status").value
    expect(dropped).toMatchObject({ phase: "live", safeHead: { oid: a0 }, blockers: [] })
    // The line's tip is A2 replayed without A1, kept only in the host's private repository.
    expect(dropped["unsafeHead"]).not.toBe(a2)

    // 3. A3 fixes the check on the user's branch, which still holds A1: the line rejoins the branch and verifies A3.
    const a3 = commit("state.txt", "green\n", "A3")
    expect(run("verify", "HEAD")).toMatchObject({ code: 0, value: { state: "done", oid: a3, proof: { oid: a3 } } })
    healthy(a3)
    expect(run("status").value).toMatchObject({ safeHead: { oid: a3 } })

    // 4. A4 turns it red again. A speculative check runs it, fails and moves nothing; the verification drops A4.
    const a4 = commit("state.txt", "red\n", "A4")
    expect(run("check", "--unsafe")).toMatchObject({ code: 1, value: { state: "failed", oid: a4 } })
    expect(run("status").value).toMatchObject({ safeHead: { oid: a3 }, unsafeHead: a4 })
    const again = run("verify", "HEAD")
    expect(again).toMatchObject({ code: 1, value: { state: "failed", oid: a4, issue: { code: "failed_check" } } })
    expect(String((again.value["issue"] as { message: string }).message)).toContain(a4.slice(0, 12))
    healthy(a3)

    // 5. A5 fixes it: the branch's A4 and A5 are folded onto A3 and A5 is verified. Nothing is left blocked.
    const a5 = commit("state.txt", "green\n", "A5")
    expect(run("verify", "HEAD")).toMatchObject({ code: 0, value: { state: "done", oid: a5, proof: { oid: a5 } } })
    healthy(a5)
    expect(run("status").value).toMatchObject({ safeHead: { oid: a5 } })
    expect(git("status", "--porcelain")).toBe("")
    Fs.rmSync(root, { recursive: true, force: true })
  }, 900_000)
})

/** Resolve once no process has `pid`: the SDK's close stops waiting after its SIGKILL. */
const exited = async (pid: number | null): Promise<void> => {
  for (let waited = 0; pid !== null && waited < 10_000; waited += 20) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  if (pid !== null) throw new Error(`MCP server ${pid} did not exit`)
}

/**
 * A real MCP SDK client over real stdio pipes to `smithers-ci mcp --factory`. Its `close` returns only once the
 * server process is gone, so no later command shares the factory's state with it.
 */
const mcp = async (grants: ReadonlyArray<string>): Promise<SdkClient> => {
  const client = new Client({ name: "factory-e2e", version: "1.0.0" })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, "mcp", "--factory", ...grants],
    cwd: checkout,
    env,
    stderr: "ignore"
  })
  await client.connect(transport)
  const pid = transport.pid
  return Object.assign(client, {
    close: async () => {
      await Client.prototype.close.call(client)
      await exited(pid)
    }
  })
}

describe("P33 the factory MCP server over stdio", () => {
  it("lists only granted tools, runs ci_status and denies ci_configure under --allow-run", async () => {
    expect(json("attach").code).toBe(0)
    const client = await mcp(["--allow-run"])
    try {
      expect(client.getServerVersion()?.name).toBe("smithers-ci-factory")
      const listed = await client.listTools()
      expect(ListToolsResultSchema.parse(listed).tools.map((tool) => tool.name)).toEqual([
        "ci_status",
        "ci_inspect",
        "ci_queue",
        "ci_repairs",
        "ci_repair",
        "ci_cacheSignals",
        "ci_cacheSilences",
        "ci_settings",
        "ci_operation",
        "ci_events",
        "ci_sync",
        "ci_verify"
      ])
      const status = await client.callTool({ name: "ci_status", arguments: {} })
      expect(status.isError).toBe(false)
      expect(status.structuredContent).toMatchObject({ repo: "orchard", phase: "live", scopes: ["read", "run"] })
      const denied = await client.callTool({
        name: "ci_configure",
        arguments: { key: "k1", rev: 0, patch: { confidenceBps: 9500 } }
      })
      expect(denied.isError).toBe(true)
      expect(JSON.parse(denied.content[0]!.text)).toMatchObject({
        code: "denied",
        message: "This needs the manage grant."
      })
    } finally {
      await client.close()
    }
    expect(json("settings").value).toMatchObject({ confidenceBps: 9900, rev: 0 })
  })

  it("lists all 20 tools only when every grant is asked for, each valid for the MCP SDK", async () => {
    const client = await mcp(["--allow-attach", "--allow-run", "--allow-queue", "--allow-repair", "--allow-manage"])
    try {
      const listed = await client.listTools()
      expect(ListToolsResultSchema.parse(listed).tools).toHaveLength(20)
      expect(listed.nextCursor).toBeUndefined()
    } finally {
      await client.close()
    }
    const refused = spawnSync(process.execPath, [bin, "mcp", "--factory", "--allow-everything"], {
      cwd: checkout,
      env,
      encoding: "utf8"
    })
    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain("unknown grant --allow-everything")
  })
})

describe("the eval runner", () => {
  // Every slug now names its test (test/integration/ChainEval.test.ts covers an entry with none).
  it("passes the boundary slug and refuses an unknown slug or an absent manifest with exit 2", () => {
    const out = temp("chain-eval")
    const run = (...args: Array<string>) =>
      spawnSync(process.execPath, [evalRunner, ...args, "--out", out], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 600_000
      })
    try {
      const boundary = run("boundary", "--seed", "6301")
      expect(boundary.status, boundary.stdout + boundary.stderr).toBe(0)
      const receipt = JSON.parse(Fs.readFileSync(Path.join(out, "boundary-6301.json"), "utf8"))
      expect(receipt).toMatchObject({ v: 1, seed: 6301, slug: "boundary", exit: 0 })
      expect(receipt.results[0].passed).toBeGreaterThan(0)
      expect(run("no-such-slug", "--seed", "6301").status).toBe(2)
      expect(run("rrg-1000", "--manifest", Path.join(out, "absent.json")).status).toBe(2)
    } finally {
      Fs.rmSync(out, { recursive: true, force: true })
    }
  })
})
