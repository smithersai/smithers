/**
 * Local Bun and Jest file selection and optional independent verification.
 *
 * @since 1.0.0
 */

import { execFileSync, spawn } from "node:child_process"
import { lstatSync, readFileSync, realpathSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { gitArguments } from "../replay/GitArguments.ts"
import { selectFileTests } from "./BunSelection.ts"
import type { PredictCliOptions } from "./CliArgs.ts"
import type { PredictiveConfig } from "./Contract.ts"
import {
  contentFingerprint,
  LIVE_DEPENDENCY_ANALYZER_VERSION,
  LIVE_DEPENDENCY_CACHE_SCHEMA_VERSION,
  loadLiveDependencyCache,
  saveLiveDependencyCache
} from "./DependencyCache.ts"
import { sealVerifiedModel } from "./Validate.ts"

type Decision = ReturnType<typeof selectFileTests>["decisions"][number]

const list = (text: string) => text.split("\0").filter(Boolean)

const checkout = (root: string, ref: string, env: Record<string, string>) => {
  const git = (...args: Array<string>) =>
    execFileSync("git", gitArguments(["--no-optional-locks", ...args]), {
      cwd: root,
      env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    })
  if (git("rev-parse", "--show-prefix").trim()) throw new Error("Run predictive selection from the repository root.")
  const revision = (name: string) => git("rev-parse", "--verify", "--end-of-options", name + "^{commit}").trim()
  const base = revision(ref)
  const commit = revision("HEAD")
  const untracked = list(git("ls-files", "--others", "--exclude-standard", "-z"))
  const changed = new Set([...list(git("diff", "--no-renames", "--name-only", "-z", base, "--")), ...untracked])
  const files = new Map<string, string>()
  for (const path of [...list(git("ls-files", "--cached", "-z")), ...untracked]) {
    if (/(^|\/)node_modules\//.test(path)) continue
    if (!/\.[cm]?[jt]sx?$|(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|bunfig\.toml)$/.test(path)) continue
    const full = resolve(root, path)
    const info = lstatSync(full, { throwIfNoEntry: false })
    if (!info?.isFile() || !realpathSync(full).startsWith(root + sep)) continue
    files.set(path, readFileSync(full, "utf8"))
  }
  return { base, commit, changed: [...changed].sort(), files }
}

// Preserve package-local conditions, isolation flags and timeout wrappers.
// Only forward file arguments to a simple test command. A positional "src"
// would expand Bun's filter and silently run the whole source directory.
const scripts = (files: ReadonlyMap<string, string>) => {
  const commands = new Map<string, ReadonlyArray<string>>()
  const sourceOnly = new Set<string>()
  for (const [path, text] of files) {
    if (!/(^|\/)package\.json$/.test(path)) continue
    const script: unknown = JSON.parse(text)?.scripts?.test
    if (typeof script !== "string") continue
    const directory = path.slice(0, -"package.json".length).replace(/\/$/, "") || "."
    if (
      /^bun test(?:\s+(?:src|--(?:only-failures|no-isolate|isolate|conditions=[\w.-]+|(?:timeout|parallel)(?:=| )\d+)))*$/
        .test(script)
    ) {
      if (script.split(/\s+/).includes("src")) sourceOnly.add(directory)
      commands.set(directory, script.split(/\s+/).slice(1).filter((arg) => arg !== "src"))
    } else if (/^bun run [\w./-]*test\.ts(?:\s+--timeout=\d+)?$/.test(script)) {
      commands.set(directory, script.split(/\s+/).slice(1))
    }
  }
  return { commands, sourceOnly }
}

// Preview never evaluates project configuration. With explicit execution
// permission Jest can discover its own suites, including custom testMatch.
const jestBin = "node_modules/jest/bin/jest.js"
const jestList = (root: string, env: Record<string, string>, listFile?: string) => {
  const raw = listFile
    ? readFileSync(resolve(root, listFile), "utf8")
    : execFileSync(process.execPath, [jestBin, "--listTests", "--runInBand", "--json"], {
      cwd: root,
      env,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000
    })
  const paths: unknown = JSON.parse(raw)
  if (!Array.isArray(paths)) throw new Error("Expected Jest --listTests --json output.")
  return paths.map((path: unknown) => {
    if (typeof path !== "string") throw new Error("Expected a Jest suite path.")
    return relative(root, resolve(root, path)).split(sep).join("/")
  })
}

const runBatches = async (
  jest: boolean,
  root: string,
  env: Record<string, string>,
  commands: ReadonlyMap<string, ReadonlyArray<string>> | undefined,
  decisions: ReadonlyArray<Decision>,
  signal?: AbortSignal
) => {
  const start = performance.now()
  const batches: Array<{ project: string; files: Array<string>; exitCode: number; elapsedMs: number }> = []
  const projects = Map.groupBy(decisions, (decision) => decision.project).entries()
  const worker = async () => {
    for (const [project, group] of projects) {
      const cwd = resolve(root, project)
      const args = jest
        ? [jestBin, "--ci", "--runInBand", "--forceExit", "--coverage=false", "--runTestsByPath"]
        : commands?.get(project) ?? ["test"]
      const execute = async (files: Array<string>) => {
        const before = performance.now()
        const exitCode = await new Promise<number>((done, reject) => {
          const child = spawn(jest ? process.execPath : "bun", [...args, ...files], {
            cwd,
            env,
            stdio: ["ignore", 2, 2],
            signal
          })
          child.on("error", reject)
          child.on("close", (code) => done(code ?? 1))
        })
        batches.push({ project, files, exitCode, elapsedMs: performance.now() - before })
      }
      let files: Array<string> = []
      let length = 0
      for (const decision of group) {
        const path = "./" + decision.file.slice(project === "." ? 0 : project.length + 1)
        if (files.length && length + path.length > 24000) {
          await execute(files)
          files = []
          length = 0
        }
        files.push(path)
        length += path.length + 3
      }
      await execute(files)
    }
  }
  // Bound concurrency across packages. A package can share setup or temporary
  // files, so its argument batches always run serially.
  const workers = await Promise.allSettled([worker(), worker(), worker()])
  for (const result of workers) if (result.status === "rejected") throw result.reason
  return { batches, failed: batches.some((batch) => batch.exitCode !== 0), elapsedMs: performance.now() - start }
}

/**
 * Run against the current working tree. An empty selection starts no process.
 * Test output goes to stderr so stdout remains a single machine-readable report.
 *
 * @category commands
 * @since 1.0.0
 */
export const fileTestCommand = async (
  options: PredictCliOptions,
  directory: string,
  env: Record<string, string>,
  storeDir: string,
  config: PredictiveConfig,
  disabled: boolean,
  signal?: AbortSignal
) => {
  const start = performance.now()
  const root = realpathSync(directory)
  const model = !disabled && options.model
    ? sealVerifiedModel(JSON.parse(readFileSync(resolve(root, options.model), "utf8")))
    : undefined
  if (!disabled && options.model && !model) throw new Error("Invalid predictive model.")
  const snapshot = checkout(root, options.base ?? "HEAD^", env)
  const jest = options.subcommand === "jest"
  const runner = jest ? "Jest" : "Bun"
  const jestSuites = jest ? jestList(root, env, options.testList) : undefined
  const { commands, sourceOnly } = options.packageScripts
    ? scripts(snapshot.files)
    : { commands: undefined, sourceOnly: undefined }
  const projects = options.targets ?? (commands && [...commands.keys()])
  if (commands && projects?.some((project) => !commands.has(project))) {
    throw new Error("A requested package has no supported Bun test script.")
  }
  const cachePath = join(storeDir, runner.toLowerCase() + "-imports.json")
  const cache = loadLiveDependencyCache(cachePath)
  const syntaxByFingerprint = cache.status === "hit" ? cache.data.syntaxByFingerprint : new Map()
  const previousSize = syntaxByFingerprint.size
  const plan = selectFileTests({
    ...snapshot,
    jestSuites,
    at: Date.now(),
    model,
    mandatory: config.mandatory,
    projects,
    sourceOnly,
    threshold: disabled ? 0 : options.threshold,
    syntax: { syntaxByFingerprint, contentFingerprint }
  })
  if (plan.total === 0) throw new Error("No " + runner + " test files found in the requested packages.")
  if (projects) {
    const found = new Set(plan.decisions.map((decision) => decision.project))
    for (const project of options.targets ?? []) {
      if (!found.has(project)) throw new Error("No Bun test files found in " + project)
    }
  }
  if (plan.syntaxMisses || previousSize !== syntaxByFingerprint.size) {
    saveLiveDependencyCache(cachePath, {
      schemaVersion: LIVE_DEPENDENCY_CACHE_SCHEMA_VERSION,
      analyzerVersion: LIVE_DEPENDENCY_ANALYZER_VERSION,
      resolutionFingerprint: runner.toLowerCase(),
      syntaxByFingerprint,
      edgesByPath: new Map(),
      manifestsByKey: new Map()
    })
  }
  const planningMs = performance.now() - start
  const result = options.run
    ? await runBatches(jest, root, env, commands, plan.decisions.filter((d) => d.run), signal)
    : undefined
  const audit = options.audit
    ? await runBatches(jest, root, env, commands, plan.decisions.filter((d) => !d.run), signal)
    : undefined
  return {
    ...plan,
    runner,
    base: snapshot.base,
    changed: snapshot.changed,
    disabled,
    planningMs,
    result,
    audit,
    falseGreen: audit && !result?.failed ? audit.failed : undefined,
    exitCode: result?.failed || audit?.failed ? 1 : 0
  }
}
