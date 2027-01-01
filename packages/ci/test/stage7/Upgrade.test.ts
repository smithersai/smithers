/**
 * P38 `upgrade`: a repository that used the legacy Smithers CI surfaces keeps them across an upgrade, a factory
 * attach, a downgrade (detach) and a re-upgrade (attach again). The legacy public exports, exit codes,
 * `status <32-hex>`, `check`, the v1 `smithers_ci` MCP tool and saved replay reports stay intact; authored
 * `PACKAGE.ts` is never evaluated or deleted; nothing reports a pass it did not observe; and a store written by a
 * newer release is refused by this one without being opened or changed.
 */

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as ChildProcess from "node:child_process"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { DatabaseSync } from "node:sqlite"
import * as Url from "node:url"
import { afterAll, describe, expect, it } from "vitest"
import { loadBuildEngine, materializeBundle, runSynthesized } from "../../src/adapters/Build.ts"
import { LocalStoreVersionError, openLocalStore } from "../../src/api/LocalStore.ts"
import type { Graph } from "../../src/chain/index.ts"
import { runFactory } from "../../src/cli/FactoryCli.ts"
import { runSaved, saveLocalRunReport } from "../../src/cli/Saved.ts"
import * as Ci from "../../src/index.ts"
import * as Predictive from "../../src/predictive/index.ts"

const packageDir = Url.fileURLToPath(new URL("../../", import.meta.url))
const launcher = Url.fileURLToPath(new URL("../../bin/smithers-ci.mjs", import.meta.url))
const engineDir = Path.resolve(packageDir, "../smithers/build/build-cli")

/** The launcher's router, the one place that decides between the factory and the legacy commands. */
const { isFactoryInvocation } = (await import(Url.pathToFileURL(launcher).href)) as {
  readonly isFactoryInvocation: (args: ReadonlyArray<string>) => boolean
}

const made: Array<string> = []
afterAll(() => {
  for (const directory of made.splice(0)) Fs.rmSync(directory, { recursive: true, force: true })
})

/** A fresh directory under the OS temporary directory, by the path git and child processes see. */
const temp = (prefix: string): string => {
  const directory = Fs.mkdtempSync(Path.join(Fs.realpathSync(Os.tmpdir()), `smithers-ci-p38-${prefix}-`))
  made.push(directory)
  return directory
}

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  ChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: String(process.env["PATH"]),
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Ada",
      GIT_AUTHOR_EMAIL: "ada@example.invalid",
      GIT_COMMITTER_NAME: "Ada",
      GIT_COMMITTER_EMAIL: "ada@example.invalid"
    }
  }).trim()

/** Every file under `root` but `.git`, by relative path, with its bytes. */
const tree = (root: string): ReadonlyArray<readonly [string, string]> =>
  (Fs.readdirSync(root, { recursive: true, withFileTypes: true }) as ReadonlyArray<Fs.Dirent>)
    .filter((entry) => entry.isFile())
    .map((entry) => Path.relative(root, Path.join(entry.parentPath, entry.name)))
    .filter((file) => file.split(Path.sep)[0] !== ".git")
    .sort()
    .map((file) => [file, Fs.readFileSync(Path.join(root, file), "hex")] as const)

/**
 * A repository as a legacy user left it: an authored `PACKAGE.ts` and `.smithers/WORKSPACE.ts` that each write a
 * canary when evaluated, one passing and one failing saved local run in the legacy saved-replay store, and private
 * state outside the checkout.
 */
const legacyRepository = () => {
  const root = temp("legacy")
  const checkout = Path.join(root, "press")
  const home = Path.join(root, "home")
  const state = Path.join(home, "state")
  const canary = Path.join(root, "canary")
  Fs.mkdirSync(Path.join(checkout, ".smithers"), { recursive: true })
  Fs.mkdirSync(home)
  const evil = `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(canary)}, "evaluated")\n`
  Fs.writeFileSync(Path.join(checkout, "PACKAGE.ts"), `${evil}export const Package = { name: "press" }\n`)
  Fs.writeFileSync(Path.join(checkout, ".smithers", "WORKSPACE.ts"), `${evil}export const Workspace = {}\n`)
  Fs.writeFileSync(Path.join(checkout, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }))
  Fs.writeFileSync(Path.join(checkout, "input.txt"), "ok\n")
  git(checkout, "init", "-q", "-b", "main")
  git(checkout, "add", ".")
  git(checkout, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "authored declarations")
  const head = git(checkout, "rev-parse", "HEAD")
  const env = {
    PATH: String(process.env["PATH"]),
    HOME: home,
    TMPDIR: Os.tmpdir(),
    XDG_STATE_HOME: state,
    SMITHERS_CI_STATE_DIR: Path.join(root, "factory-state"),
    ...(process.env["VIBELANG_CACHE_DIR"] === undefined
      ? {}
      : { VIBELANG_CACHE_DIR: process.env["VIBELANG_CACHE_DIR"] }),
    ...(process.env["NODE_COMPILE_CACHE"] === undefined
      ? {}
      : { NODE_COMPILE_CACHE: process.env["NODE_COMPILE_CACHE"] })
  }
  const saved = (ok: boolean) => {
    const id = saveLocalRunReport(checkout, env, {
      runner: "smithers-ci",
      command: "smithers-ci check",
      ok,
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_004_000,
      head,
      branch: "main",
      dirty: false,
      targets: [
        { label: "//:build", status: "hit", durationMs: 10 },
        ok
          ? { label: "//:test", status: "ran", durationMs: 3000 }
          : { label: "//:test", status: "failed", durationMs: 3000, exitCode: 1, error: "test failed" }
      ]
    })
    expect(id).toMatch(/^[a-f0-9]{32}$/)
    return id!
  }
  const passing = saved(true)
  const failing = saved(false)
  const runs = Path.join(state, "smithers-ci", "runs")
  return { root, checkout, home, state, canary, env, head, passing, failing, runs }
}

type Legacy = ReturnType<typeof legacyRepository>

/** Run the real launcher from the checkout, as a person's shell would. */
const launch = (repo: Legacy, args: ReadonlyArray<string>, input = "") => {
  const result = ChildProcess.spawnSync(process.execPath, [launcher, ...args], {
    cwd: repo.checkout,
    env: repo.env,
    input,
    encoding: "utf8",
    // The first spawn may compile the checkout's sources cold.
    timeout: 240_000
  })
  return { code: result.status, stdout: result.stdout, stderr: result.stderr }
}

async function* noInput(): AsyncGenerator<string> {}

/** Run a factory verb in-process over the same command line the launcher hands it. */
const factory = async (repo: Legacy, args: ReadonlyArray<string>) => {
  let stdout = ""
  let stderr = ""
  const code = await runFactory(args, repo.checkout, repo.env, {
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
    stdin: noInput()
  }, "1.0.0")
  return { code, stdout, stderr }
}

const parsed = (text: string): Record<string, unknown> => JSON.parse(text.trim()) as Record<string, unknown>

/** Every file the legacy saved-replay store holds, with its bytes. */
const storeBytes = (repo: Legacy) => tree(repo.runs)

/**
 * The public names `src/index.ts` exported in the last release before the factory (ce3f1db4da, 1.0.0-rc.30), and
 * the earlier contracts: each must stay exported with the same kind.
 */
const legacyNamespaces = [
  "Closure",
  "Command",
  "Inventory",
  "Parts",
  "Plan",
  "ReplayReport",
  "RunRecord",
  "Selection",
  "Shard",
  "TargetMap",
  "Worktree",
  "Predictive"
] as const
const legacyFunctions = [
  "recommendationOf",
  "check",
  "reproduce",
  "comparisonWorkflow",
  "hostedFiles",
  "hostedJobs",
  "hostedWorkflow"
] as const

describe("P38 upgrade: legacy surfaces survive upgrade, attach, downgrade and re-upgrade", () => {
  it("P38 keeps every legacy public export of src/index.ts with its kind, and the exit-code contract", () => {
    const exported: Readonly<Record<string, unknown>> = { ...Ci }
    for (const name of legacyNamespaces) {
      const value = exported[name]
      expect([name, typeof value]).toEqual([name, "object"])
      expect([name, Object.keys(value as object).length > 0]).toEqual([name, true])
    }
    for (const name of legacyFunctions) expect([name, typeof exported[name]]).toEqual([name, "function"])
    // The published entry points the seam names are still where a legacy consumer finds them.
    const manifest = JSON.parse(Fs.readFileSync(Path.join(packageDir, "package.json"), "utf8")) as {
      readonly exports: Readonly<Record<string, string>>
      readonly bin: Readonly<Record<string, string>>
    }
    expect(manifest.exports["."]).toBe("./src/index.ts")
    expect(manifest.bin["smithers-ci"]).toBe("./bin/smithers-ci.mjs")
    // Exit codes 0 to 3 are those of the first contract (1dce256a6c); 4 was added, never renumbered.
    expect(Ci.Command.exitCodes).toEqual({ ok: 0, mismatch: 1, usage: 2, unsupported: 3, failed: 4 })
    expect(Ci.Command.name).toBe("smithers-ci")
  })

  it("P38 routes status <32-hex> to the legacy saved replay, refuses other ids, and never infers a pass", async () => {
    const repo = legacyRepository()
    const unknown = "0123456789abcdef0123456789abcdef"
    expect(unknown === repo.passing || unknown === repo.failing).toBe(false)
    // The router: `status <id>` stays legacy, bare `status` (flags only) is the factory's.
    expect(isFactoryInvocation(["status", repo.passing])).toBe(false)
    expect(isFactoryInvocation(["--json", "status", repo.passing])).toBe(false)
    expect(isFactoryInvocation(["status"])).toBe(true)
    expect(isFactoryInvocation(["status", "--json"])).toBe(true)

    const before = storeBytes(repo)
    const passing = launch(repo, ["status", repo.passing, "--json"])
    expect(passing.code, passing.stderr).toBe(0)
    expect(parsed(passing.stdout)).toMatchObject({
      id: repo.passing,
      kind: "ci",
      state: "complete",
      ok: true,
      code: 0,
      head: repo.head,
      counts: { total: 2, hit: 1, ran: 1, failed: 0 }
    })
    // A failed saved run is reported failed: the status command answers, the run is never called a pass.
    const failing = launch(repo, ["--json", "status", repo.failing])
    expect(failing.code, failing.stderr).toBe(0)
    expect(parsed(failing.stdout)).toMatchObject({ id: repo.failing, state: "failed", ok: false, code: 1 })
    expect(parsed(failing.stdout)["failedTargets"]).toEqual(["//:test"])

    // An unknown 32-hex id is a usage refusal, never a pass.
    const missing = launch(repo, ["status", unknown, "--json"])
    expect([missing.code, parsed(missing.stderr)]).toEqual([2, { error: "No such benchmark in this checkout." }])
    // Bare `status` is the factory's, which says this repository is not attached yet.
    const bare = launch(repo, ["status"])
    expect([bare.code, bare.stdout + bare.stderr]).toEqual([3, expect.stringContaining("not attached")])

    // Any id that is not exactly 32 lowercase hex digits never reaches the store and exits with usage.
    const malformed = [
      repo.passing.slice(1),
      `${repo.passing}0`,
      repo.passing.toUpperCase(),
      `${repo.passing.slice(1)}g`,
      "../../etc",
      ""
    ]
    for (const id of malformed) {
      expect([id, await runSaved(["status", id, "--json"], repo.checkout, repo.env)]).toEqual([id, 2])
    }
    // Reading never changed the saved store.
    expect(storeBytes(repo)).toEqual(before)
  }, 120_000)

  it(
    "P38 never evaluates or deletes an authored PACKAGE.ts across attach, detach, re-attach and a synthesized run",
    async () => {
      const repo = legacyRepository()
      const authored = tree(repo.checkout)
      const saved = storeBytes(repo)
      const unchanged = () => {
        expect(Fs.existsSync(repo.canary)).toBe(false)
        expect(tree(repo.checkout)).toEqual(authored)
        expect(git(repo.checkout, "status", "--porcelain", "--ignored")).toBe("")
        expect(storeBytes(repo)).toEqual(saved)
      }

      // Upgrade: attach folds history from private state.
      const attached = await factory(repo, ["attach", "--history", "all"])
      expect(attached.code, attached.stderr).toBe(0)
      expect(attached.stdout).toMatch(/^Attached \(op_[0-9a-f]{8}_1 · done\) · [0-9a-f]{8}\n$/)
      unchanged()
      const status = await factory(repo, ["status", "--json"])
      expect(status.code, status.stderr).toBe(0)
      expect(parsed(status.stdout)["unsafeHead"]).toBe(repo.head)
      // No inferred pass: attaching alone proves nothing about HEAD.
      expect(parsed(status.stdout)["safeHead"]).not.toMatchObject({ oid: repo.head })
      // The legacy saved replay answers the same while attached.
      expect(await runSaved(["status", repo.passing], repo.checkout, repo.env)).toBe(0)

      // Downgrade: detach keeps private receipts and modifies no checkout file.
      const detached = await factory(repo, ["detach"])
      expect(detached.code, detached.stderr).toBe(0)
      expect(detached.stdout).toContain("0 checkout files modified")
      unchanged()
      expect(await runSaved(["status", repo.failing], repo.checkout, repo.env)).toBe(0)
      expect((await factory(repo, ["sync"])).code).toBe(3)

      // Re-upgrade: attach again over the kept state.
      const again = await factory(repo, ["attach", "--json"])
      expect(again.code, again.stderr).toBe(0)
      expect(parsed(again.stdout)).toMatchObject({ state: "done" })
      unchanged()

      // The synthesized path: Smithers build runs a lowered graph with --ignore-repo-declarations and never walks the
      // checkout's PACKAGE.ts or .smithers/WORKSPACE.ts.
      const graph: Graph = {
        inventory: "i",
        rulesVersion: "r",
        labels: "l",
        deterministicEdges: "e",
        required: [],
        units: [{
          id: "app",
          rule: "shell",
          attrs: "a",
          deps: [],
          inputs: "x",
          outputs: "y",
          boundary: "hard",
          capabilities: "c"
        }],
        declarations: [["app", "cat input.txt"]]
      }
      const evidence = await Effect.runPromise(Effect.gen(function*() {
        const engine = yield* loadBuildEngine(engineDir)
        const bundle = yield* materializeBundle(graph, {
          hostStateDir: Path.join(repo.root, "bundles"),
          tenant: "acme",
          repo: "press"
        })
        expect(bundle.path.startsWith(repo.checkout)).toBe(false)
        const discovered = yield* Effect.promise(() =>
          engine.discover(repo.checkout, { workspaceFile: bundle.path, ignoreRepoDeclarations: true })
        )
        expect(discovered).toMatchObject({ packageFiles: [], ignoreRepoDeclarations: true })
        return yield* runSynthesized(engine, {
          checkout: repo.checkout,
          bundle,
          targets: ["//:app"],
          cache: false,
          environment: { PATH: String(process.env["PATH"]), HOME: repo.home }
        })
      }))
      expect(evidence.targets.map((target) => [target.label, target.status])).toEqual([["//:app", "passed_fresh"]])
      unchanged()
    },
    180_000
  )

  it("P38 keeps the legacy check verb and the v1 smithers_ci MCP tool over the saved replay", () => {
    const repo = legacyRepository()
    // Bare `check` stays the legacy workspace check; only `check --unsafe` is the factory's.
    expect(isFactoryInvocation(["check"])).toBe(false)
    expect(isFactoryInvocation(["check", "--json"])).toBe(false)
    expect(isFactoryInvocation(["check", "--unsafe"])).toBe(true)
    const help = launch(repo, ["check", "--help"])
    expect([help.code, help.stdout]).toEqual([0, expect.stringContaining("smithers-ci check [--base REF]")])
    const refused = launch(repo, ["check", "--no-such-flag"])
    expect(refused.code).toBe(2)
    expect(Fs.existsSync(repo.canary)).toBe(false)

    // Bare `mcp` stays the v1 code mode server; `mcp --factory` is the factory's.
    expect(isFactoryInvocation(["mcp"])).toBe(false)
    expect(isFactoryInvocation(["mcp", "--allow-run"])).toBe(false)
    const frame = (id: number, method: string, params: object = {}) =>
      JSON.stringify({ jsonrpc: "2.0", id, method, params })
    const cell = (id: number, code: string) => frame(id, "tools/call", { name: "smithers_ci", arguments: { code } })
    const call = (name: string, input: object) =>
      `ctx.done(JSON.stringify(await ctx.call(${JSON.stringify(name)}, ${JSON.stringify(input)})))`
    const frames = [
      frame(1, "initialize"),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      frame(2, "tools/list"),
      cell(3, call("status", { id: repo.passing })),
      cell(4, call("report", { id: repo.failing })),
      cell(5, call("status", { id: "0123456789abcdef0123456789abcdef" })),
      cell(6, call("check", {}))
    ]
    const served = launch(repo, ["mcp"], `${frames.join("\n")}\n`)
    expect(served.code, served.stderr).toBe(0)
    const answers = new Map(
      served.stdout.trim().split("\n").map((line) => {
        const message = JSON.parse(line) as { readonly id: number; readonly result: Record<string, unknown> }
        return [message.id, message.result] as const
      })
    )
    expect([...answers.keys()]).toEqual([1, 2, 3, 4, 5, 6])
    expect(answers.get(1)).toMatchObject({ serverInfo: { name: "smithers-ci", version: "1" } })
    const tools = answers.get(2)!["tools"] as ReadonlyArray<Record<string, unknown>>
    expect(tools.map((tool) => tool["name"])).toEqual(["smithers_ci"])
    expect(tools[0]).toMatchObject({
      inputSchema: { type: "object", required: ["code"], additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false }
    })
    const cellOf = (id: number) => {
      const result = answers.get(id) as {
        readonly content: ReadonlyArray<{ readonly text: string }>
        readonly isError: boolean
      }
      return { isError: result.isError, text: result.content[0]!.text }
    }
    const status = cellOf(3)
    expect(status.isError).toBe(false)
    expect(JSON.parse(status.text)).toMatchObject({
      ok: true,
      exitCode: 0,
      result: { id: repo.passing, state: "complete", ok: true, code: 0 }
    })
    // The saved failing report comes back intact, with the failing exit code: never a pass.
    const report = cellOf(4)
    expect(report.isError).toBe(false)
    expect(JSON.parse(report.text)).toMatchObject({
      ok: false,
      exitCode: 1,
      result: { id: repo.failing, kind: "ci", ok: false, counts: { total: 2, failed: 1 } }
    })
    expect(JSON.parse(cellOf(5).text)).toMatchObject({ ok: false, exitCode: 2 })
    // A read-only server refuses to run repository scripts.
    expect(cellOf(6)).toEqual({ isError: true, text: "Unsupported operation or arguments" })
    expect(Fs.existsSync(repo.canary)).toBe(false)
  }, 180_000)

  it(
    "P38 refuses a saved replay and a predictive model written by a newer release without changing their bytes",
    async () => {
      const repo = legacyRepository()
      // A saved run whose plan a newer release wrote under schema 2.
      const planFile = Path.join(repo.runs, Fs.readdirSync(repo.runs)[0]!, repo.passing, "plan.json")
      const plan = JSON.parse(Fs.readFileSync(planFile, "utf8")) as Record<string, unknown>
      expect(plan["schema"]).toBe(1)
      Fs.chmodSync(planFile, 0o600)
      Fs.writeFileSync(planFile, JSON.stringify({ ...plan, schema: 2 }))
      const before = storeBytes(repo)
      const newer = launch(repo, ["status", repo.passing, "--json"])
      expect([newer.code, parsed(newer.stderr)]).toEqual([2, { error: "Invalid saved plan." }])
      const report = launch(repo, ["report", repo.passing, "--json"])
      expect(report.code).toBe(2)
      expect(report.stdout).toBe("")
      // Listing warns about the newer run and keeps it; the current run is still listed.
      const listed = launch(repo, ["report", "list", "--json"])
      expect(listed.code, listed.stderr).toBe(0)
      expect((JSON.parse(listed.stdout) as ReadonlyArray<{ readonly id: string }>).map((row) => row.id)).toEqual([
        repo.failing
      ])
      expect(parsed(listed.stderr)).toMatchObject({ id: repo.passing })
      // Saving another run prunes nothing it cannot read.
      expect(saveLocalRunReport(repo.checkout, repo.env, {
        runner: "smithers-ci",
        command: "smithers-ci check",
        ok: true,
        startedAt: 1_700_000_010_000,
        finishedAt: 1_700_000_011_000,
        targets: [],
        maxRuns: 1
      })).toMatch(/^[a-f0-9]{32}$/)
      // The newer run is never pruned: every one of its files keeps its bytes.
      const after = new Map(storeBytes(repo))
      const newerFiles = before.filter(([file]) => file.includes(repo.passing))
      expect(newerFiles.length).toBeGreaterThanOrEqual(3)
      for (const [file, bytes] of newerFiles) expect([file, after.get(file)]).toEqual([file, bytes])

      // A predictive model a newer release wrote: the current store refuses it with its typed error.
      const directory = Path.join(repo.home, "predictive")
      const sample = (c: number, failed: boolean): Predictive.PredictiveObservation => ({
        commit: `c-${c}`,
        at: 1_700_000_000_000 + c * Predictive.DAY_MS,
        target: failed ? "//pkg/a:unit" : "//pkg/b:unit",
        project: failed ? "pkg/a" : "pkg/b",
        files: [failed ? "pkg/a/src/app.ts" : "pkg/b/src/other.ts"],
        attempts: failed ? [false] : [true],
        failed,
        flaky: false,
        durationMs: 100,
        graphDistance: failed ? 0 : 2
      })
      const model = Predictive.trainPredictiveModel([sample(1, true), sample(2, false)])
      expect(model.schemaVersion).toBe(Predictive.SCHEMA_VERSION)
      const store = Layer.provide(Predictive.Store.layerFile(directory), NodeServices.layer)
      const read = Effect.gen(function*() {
        const opened = yield* Predictive.Store.PredictiveStore
        return yield* Effect.result(opened.readModel())
      }).pipe(Effect.provide(store))
      await Effect.runPromise(
        Effect.gen(function*() {
          const opened = yield* Predictive.Store.PredictiveStore
          yield* opened.writeModel(model)
          yield* opened.appendObservations([sample(1, true)])
        }).pipe(Effect.provide(store))
      )
      const current = await Effect.runPromise(read)
      expect(current._tag === "Success" && current.success?.receipt.modelDigest).toBe(model.receipt.modelDigest)

      const modelFile = Path.join(directory, "model.json")
      const future = `${
        JSON.stringify({
          ...model,
          schemaVersion: Predictive.SCHEMA_VERSION + 1,
          receipt: { ...model.receipt, schemaVersion: Predictive.SCHEMA_VERSION + 1 }
        })
      }\n`
      Fs.writeFileSync(modelFile, future)
      const refused = await Effect.runPromise(read)
      expect(refused._tag).toBe("Failure")
      if (refused._tag === "Failure") {
        expect(refused.failure).toBeInstanceOf(Predictive.Store.PredictiveStoreError)
        expect(refused.failure.message).toContain("Invalid or incompatible predictive model")
      }
      expect(Fs.readFileSync(modelFile, "utf8")).toBe(future)
      // The observations beside it stay readable.
      const observations = await Effect.runPromise(
        Effect.gen(function*() {
          return yield* (yield* Predictive.Store.PredictiveStore).readObservations()
        }).pipe(Effect.provide(store))
      )
      expect(observations.map((entry) => entry.commit)).toEqual(["c-1"])
    },
    180_000
  )

  // The factory's Layer 2 store stamps `PRAGMA user_version`; a store a newer release stamped is refused untouched.
  it("P38 refuses a factory Layer 2 store stamped with a newer schema version", () => {
    const directory = temp("l2")
    const file = Path.join(directory, "l2.sqlite")
    const first = openLocalStore(directory, "acme/press", "main", () => 1)
    first.close()
    const stamp = new DatabaseSync(file)
    stamp.exec("PRAGMA journal_mode = DELETE; PRAGMA user_version = 2147483647")
    stamp.close()
    const bytes = Fs.readFileSync(file)
    expect(() => openLocalStore(directory, "acme/press", "main", () => 1).close()).toThrow(LocalStoreVersionError)
    expect(() => openLocalStore(directory, "acme/press", "main", () => 1)).toThrow(/schema version 2147483647/)
    expect(Fs.readFileSync(file).equals(bytes)).toBe(true)
  })
})
