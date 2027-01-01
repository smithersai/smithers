/**
 * P39 `release`: the pre-publish release journey of `smithers-ci`, through the real release seams and the real
 * executable.
 *
 * - The packed artifact: the manifest's bin, `files` and dual ESM/CJS `publishConfig.exports`, staged by the release
 *   flow's own `stagePackage` and listed by `npm pack --dry-run`, against the layout `scripts/build.mjs` publishes
 *   and the release gate `assertExportTargets`.
 * - The npm README (`scripts/npm-readme.md`): one verified install pin shared with `README.md` and
 *   `scripts/site/preview.ts`, and links that resolve without the repository.
 * - A clean run of `bin/smithers-ci.mjs` in a fresh repository: the first verified receipt, then a job this host
 *   cannot run shown as blocked and never as passed, with the checkout byte-for-byte unchanged.
 * - The rollback drill: a crashed run's job lease drained, dispatch paused (settlement paused, line detached, new runs
 *   refused), evidence recorded before the drill preserved byte for byte, and the legacy commands still answering.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const packageRoot = fileURLToPath(new URL("../../", import.meta.url))
const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url))
const bin = Path.join(packageRoot, "bin", "smithers-ci.mjs")
const npmReadmePath = Path.join(packageRoot, "scripts", "npm-readme.md")

const made: Array<string> = []
const temp = (prefix: string): string => {
  const directory = Fs.realpathSync(Fs.mkdtempSync(Path.join(Os.tmpdir(), `p39-${prefix}-`)))
  made.push(directory)
  return directory
}
afterAll(() => {
  for (const directory of made) Fs.rmSync(directory, { recursive: true, force: true })
})

type Json = Record<string, unknown>
const record = (value: unknown, what: string): Json => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${what} is not an object`)
  return value as Json
}
const list = (value: unknown, what: string): ReadonlyArray<unknown> => {
  if (!Array.isArray(value)) throw new Error(`${what} is not an array`)
  return value
}

/** A module loaded by path, so the type checker does not follow a release script outside this package. */
const load = async (path: string): Promise<Json> => record(await import(pathToFileURL(path).href), path)
const member = <F>(module: Json, name: string): F => {
  const value = module[name]
  if (typeof value !== "function") throw new Error(`${name} is not exported as a function`)
  return value as unknown as F
}

const manifest = record(JSON.parse(Fs.readFileSync(Path.join(packageRoot, "package.json"), "utf8")), "package.json")
const version = String(manifest["version"])

// ---------------------------------------------------------------------------------------------------------------
// The packed artifact
// ---------------------------------------------------------------------------------------------------------------

interface Packed {
  readonly staged: string
  readonly stagedManifest: Json
  /** What `npm pack --dry-run` puts in the tarball, with each file's mode. */
  readonly files: ReadonlyMap<string, number>
}

let packed: Packed

/** Stage the publication tree with the release flow's own `stagePackage`, then ask npm what it would pack. */
const stageAndList = async (): Promise<Packed> => {
  const release = await load(Path.join(repoRoot, ".smithers", "flows", "release", "pack-release.mjs"))
  const stagePackage = member<(root: string, staged: string, manifest: Json) => Promise<void>>(release, "stagePackage")
  const staged = Path.join(temp("staged"), "smithers-ci")
  await stagePackage(packageRoot, staged, manifest)
  const cache = temp("npm-cache")
  const ran = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
    cwd: staged,
    env: {
      PATH: String(process.env["PATH"]),
      HOME: cache,
      npm_config_cache: cache,
      npm_config_update_notifier: "false"
    },
    encoding: "utf8",
    timeout: 90_000
  })
  expect(ran.status, ran.stderr).toBe(0)
  const result = record(list(JSON.parse(ran.stdout), "npm pack output")[0], "npm pack result")
  const files = new Map<string, number>()
  for (const entry of list(result["files"], "npm pack files")) {
    const file = record(entry, "npm pack file")
    files.set(String(file["path"]), Number(file["mode"]))
  }
  const stagedManifest = record(JSON.parse(Fs.readFileSync(Path.join(staged, "package.json"), "utf8")), "staged")
  return { staged, stagedManifest, files }
}

describe("P39 release: the packed artifact and its npm README", () => {
  beforeAll(async () => {
    packed = await stageAndList()
  }, 120_000)

  it(
    "P39 ships an executable node bin, only runtime files, and ESM+CJS exports that match the build layout",
    async () => {
      // The bin: one command, a real file with a node shebang, executable in the checkout and in the tarball.
      expect(manifest["bin"]).toEqual({ "smithers-ci": "./bin/smithers-ci.mjs" })
      const launcher = Fs.readFileSync(bin, "utf8")
      expect(launcher.split("\n")[0]).toBe("#!/usr/bin/env node")
      expect(Fs.statSync(bin).mode & 0o111).toBe(0o111)
      expect(packed.files.get("bin/smithers-ci.mjs")! & 0o111).toBe(0o111)
      // The launcher imports its sibling at run time; the tarball carries it.
      expect(launcher).toContain(`new URL("./bundle-origin.mjs", import.meta.url)`)
      expect(packed.files.has("bin/bundle-origin.mjs")).toBe(true)

      // `files` names the bin, the build, the README and the LICENSE, and never the sources or the tests.
      const files = list(manifest["files"], "files").map(String)
      expect(files).toEqual(
        expect.arrayContaining(["bin/*.mjs", "dist/**/*.js", "dist/**/*.d.ts", "LICENSE", "README.md"])
      )
      expect(files.filter((entry) => /^(?:\.\/)?(?:src|test)(?:\/|$)/.test(entry))).toEqual([])
      const shipped = [...packed.files.keys()]
      expect(shipped).toEqual(expect.arrayContaining(["package.json", "README.md", "LICENSE", "bin/smithers-ci.mjs"]))
      expect(shipped.filter((path) => /^(?:src|test|spec|benchmarks|evals|examples|scripts)\//.test(path))).toEqual([])
      expect(shipped.filter((path) => /\.(?:ts|vibe)$/.test(path) && !path.endsWith(".d.ts"))).toEqual([])

      // The published manifest (the release flow's `publicationManifest`) exports `publishConfig.exports`: an `import`
      // branch of ESM JavaScript with its declarations and a `require` branch of CommonJS with its own.
      const publishConfig = record(manifest["publishConfig"], "publishConfig")
      const exports = record(publishConfig["exports"], "publishConfig.exports")
      expect(packed.stagedManifest["exports"]).toEqual(exports)
      const root = record(exports["."], "exports['.']")
      expect(Object.keys(root)).toEqual(["import", "require"])
      const esm = record(root["import"], "import")
      const cjs = record(root["require"], "require")
      expect(esm).toEqual({ types: "./dist/esm/index.d.ts", default: "./dist/esm/index.js" })
      expect(cjs).toEqual({ types: "./dist/cjs/index.d.ts", default: "./dist/cjs/index.js" })
      expect(record(packed.stagedManifest["dependencies"], "dependencies")["vibelang-runtime"]).toBeUndefined()

      // `scripts/build.mjs` publishes `src/index.ts` at `dist/esm/index.js`; `buildLibrary` writes the CommonJS branch
      // from `dist/esm` (esbuild `outbase`) into `dist/cjs`, declarations beside each. The launcher runs the bundle the
      // manifest names, else `dist/esm/cli/main.js`.
      const build = await load(Path.join(packageRoot, "scripts", "build.mjs"))
      const packageOf = member<(file: string) => { readonly root: string; readonly manifest: Json }>(build, "packageOf")
      const publishedPath = member<(found: ReturnType<typeof packageOf>, file: string) => string>(
        build,
        "publishedPath"
      )
      const at = (source: string) => {
        const file = Path.join(packageRoot, source)
        expect(Fs.existsSync(file), source).toBe(true)
        return publishedPath(packageOf(file), file)
      }
      const index = at("src/index.ts")
      expect(index).toBe("dist/esm/index.js")
      expect(at("src/cli/main.vibe")).toBe("dist/esm/cli/main.js")
      const commonJs = (path: string) => path.replace(/^dist\/esm\//, "dist/cjs/")
      const built = [
        index,
        index.replace(/\.js$/, ".d.ts"),
        commonJs(index),
        commonJs(index).replace(/\.js$/, ".d.ts"),
        "dist/cjs/package.json",
        "dist/esm/cli/main.js"
      ]
      expect(`./${index}`).toBe(esm["default"])
      expect(`./${commonJs(index)}`).toBe(cjs["default"])
      const smthrs = record(manifest["smthrs"], "smthrs")
      expect(smthrs["bundle"]).toBe("./dist/bundle/cli.js")
      expect(launcher).toContain(`new URL("../dist/bundle/cli.js", import.meta.url)`)
      built.push("dist/bundle/cli.js")
      // npm packs every file the build writes there.
      for (const path of built) expect(files.some((glob) => Path.matchesGlob(path, glob)), path).toBe(true)

      // The release gate that reads the real tarball accepts the export map over the packed files plus the build's
      // outputs, and refuses the same map when the build's outputs are missing.
      const gate = await load(Path.join(repoRoot, ".smithers", "flows", "release", "packed-export-targets.mjs"))
      const assertExportTargets = member<(manifest: Json, files: ReadonlySet<string>) => number>(
        gate,
        "assertExportTargets"
      )
      const assertBundle = member<(manifest: Json, files: ReadonlySet<string>) => boolean>(gate, "assertBundle")
      const tarball = (paths: ReadonlyArray<string>) => new Set(paths.map((path) => `package/${path}`))
      const complete = tarball([...shipped, ...built])
      expect(assertExportTargets(packed.stagedManifest, complete)).toBe(5)
      expect(assertBundle(packed.stagedManifest, complete)).toBe(true)
      const withoutBuilt = tarball(shipped.filter((path) => !path.startsWith("dist/")))
      expect(() => assertExportTargets(packed.stagedManifest, withoutBuilt)).toThrow(
        /"\.\/dist\/esm\/index\.d\.ts" is missing/
      )
      expect(() => assertBundle(packed.stagedManifest, withoutBuilt)).toThrow(/dist\/bundle\/cli\.js/)
    },
    60_000
  )

  it("P39 the npm README is what the tarball ships, with one verified pin across README.md and previewRelease()", async () => {
    const npmReadme = Fs.readFileSync(npmReadmePath, "utf8")
    const repositoryReadme = Fs.readFileSync(Path.join(packageRoot, "README.md"), "utf8")
    expect(manifest["smthrs"]).toMatchObject({ npmReadme: "scripts/npm-readme.md" })
    // The staged tarball's README is the npm README, its pins set to this version (which they already name).
    expect(Fs.readFileSync(Path.join(packed.staged, "README.md"), "utf8")).toBe(
      npmReadme.replace(/smithers-ci@\d+\.\d+\.\d+(?:-[\w.]+)?/g, `smithers-ci@${version}`)
    )
    expect(packed.files.has("README.md")).toBe(true)

    // One pin everywhere: the npm README, the repository README and the site's verified install pin.
    const pins = (text: string) => [...text.matchAll(/smithers-ci@(\d+\.\d+\.\d+(?:-rc\.\d+)?)/g)].map((m) => m[1])
    const npmPins = pins(npmReadme)
    expect(npmPins.length).toBeGreaterThan(0)
    expect(new Set(npmPins)).toEqual(new Set([version]))
    expect(new Set(pins(repositoryReadme))).toEqual(new Set([version]))
    const preview = await load(Path.join(packageRoot, "scripts", "site", "preview.ts"))
    const previewRelease = member<() => { version: string; verb: string; command: string }>(preview, "previewRelease")
    const release = previewRelease()
    expect(release).toEqual({
      version,
      verb: "inventory",
      command: `npx --yes smithers-ci@${version} inventory`
    })
    // Until a release with `attach` is published, every surface advertises the verb the pinned release runs.
    expect(preview["attachRelease"]).toBeNull()
    for (const readme of [npmReadme, repositoryReadme]) {
      expect(readme).toContain(`npx smithers-ci@${version} ${release.verb} --json`)
      expect(readme).toContain(`bunx smithers-ci@${version} ${release.verb} --json`)
      expect(readme).toContain("`attach` and the factory commands below are not in a published release yet")
    }

    // The prerequisites it states are the ones the package and the site's walkthrough declare.
    expect(record(manifest["engines"], "engines")["node"]).toBe(">=22.19.0")
    expect(npmReadme).toContain("Node.js 22.19+")
    const project = record(
      JSON.parse(Fs.readFileSync(Path.join(repoRoot, "apps", "site", "src", "data", "project.json"), "utf8")),
      "project.json"
    )
    const terminal = record(record(project["install"], "install")["terminal"], "terminal")
    const nodeVersion = String(terminal["node"]).replace(/^Node\.js\s+/, "")
    expect(npmReadme).toContain(`walkthrough tested on Node.js ${nodeVersion}`)

    // npm shows the README without the repository: every link is absolute, an anchor of this page, or a file the
    // tarball ships.
    const headings = new Set(
      [...npmReadme.matchAll(/^#{1,6} (.+)$/gm)].map((m) =>
        m[1]!.toLowerCase().replace(/[^\w\- ]/g, "").trim().replace(/ /g, "-")
      )
    )
    const links = [...npmReadme.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!)
    expect(links.length).toBeGreaterThan(5)
    const broken = links.filter((target) => {
      if (/^https:\/\/[^\s/]+\.[^\s/]+/.test(target)) return false
      if (target.startsWith("#")) return !headings.has(target.slice(1))
      const path = Path.posix.normalize(target)
      return path.startsWith("..") || path.startsWith("/") || !packed.files.has(path)
    })
    expect(broken).toEqual([])
    expect(links).toEqual(expect.arrayContaining(["#inventory-and-replay", "./LICENSE"]))
  })
})

// ---------------------------------------------------------------------------------------------------------------
// The CLI in a fresh repository
// ---------------------------------------------------------------------------------------------------------------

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

const changed = (before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>) => [
  ...[...after.entries()].filter(([path, digest]) => before.get(path) !== digest).map(([path]) => path),
  ...[...before.keys()].filter((path) => !after.has(path))
]

/** The runner label of this host, and one of an operating system this host is not. */
const hostRunner = process.platform === "darwin"
  ? "macos-latest"
  : process.platform === "win32"
  ? "windows-latest"
  : "ubuntu-latest"
const foreignRunner = process.platform === "win32" ? "macos-latest" : "windows-latest"

interface Repository {
  readonly home: string
  readonly checkout: string
  readonly env: Record<string, string>
  readonly git: (...args: Array<string>) => string
  readonly cli: (...args: Array<string>) => { code: number | null; stdout: string; stderr: string }
  readonly json: (...args: Array<string>) => { code: number | null; value: Json }
  readonly stateDir: () => string
}

/** A fresh repository with a private home: only these variables reach the program. */
const repository = (name: string, files: Record<string, string>): Repository => {
  const home = temp(`${name}-home`)
  Fs.chmodSync(home, 0o700)
  const checkout = Path.join(temp(`${name}-checkout`), name)
  Fs.mkdirSync(checkout)
  const env = {
    PATH: String(process.env["PATH"]),
    HOME: home,
    XDG_STATE_HOME: Path.join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1"
  }
  const git = (...args: Array<string>) =>
    execFileSync("git", args, { cwd: checkout, env: gitEnv(home), encoding: "utf8" }).trim()
  git("init", "-q", "-b", "main")
  for (const [path, text] of Object.entries(files)) {
    Fs.mkdirSync(Path.dirname(Path.join(checkout, path)), { recursive: true })
    Fs.writeFileSync(Path.join(checkout, path), text)
  }
  git("add", ".")
  git("commit", "-q", "-m", "first")
  const cli = (...args: Array<string>) => {
    const ran = spawnSync(process.execPath, [bin, ...args], { cwd: checkout, env, encoding: "utf8", timeout: 120_000 })
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr }
  }
  const json = (...args: Array<string>) => {
    const ran = cli(...args, "--json")
    const last = ran.stdout.trim().split("\n").at(-1) ?? ""
    if (last === "") throw new Error(`${args.join(" ")} exited ${ran.code} with no JSON: ${ran.stderr}`)
    return { code: ran.code, value: record(JSON.parse(last), args.join(" ")) }
  }
  const stateDir = () => {
    const factory = Path.join(home, "state", "smithers-ci", "factory")
    const lines = Fs.readdirSync(factory)
    expect(lines).toHaveLength(1)
    return Path.join(factory, lines[0]!)
  }
  return { home, checkout, env, git, cli, json, stateDir }
}

const workflow = (jobs: Record<string, string>) =>
  `on: push\njobs:\n${
    Object.entries(jobs)
      .map(([job, runner]) =>
        `  ${job}:\n    runs-on: ${runner}\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm test\n`
      )
      .join("")
  }`

type Check = { readonly job: string; readonly status: string; readonly reason: string; readonly attempts: unknown }
const checksOf = (revision: Json): ReadonlyArray<Check> =>
  list(record(revision["checks"], "checks")["items"], "checks.items").map((item) => {
    const check = record(item, "check")
    return {
      job: String(check["job"]),
      status: String(check["status"]),
      reason: String(check["reason"]),
      attempts: check["attempts"]
    }
  })

describe("P39 release: a clean CLI run in a fresh repository", () => {
  let repo: Repository
  let first: string
  let second: string
  let statusJson: Json
  let statusText: string

  beforeAll(() => {
    repo = repository("orchard", {
      "package.json": JSON.stringify({ name: "orchard", scripts: { test: "node -e 0" } }),
      ".github/workflows/ci.yml": workflow({ test: hostRunner })
    })
    first = repo.git("rev-parse", "HEAD")
  })

  it("P39 reports a first verified receipt for a fresh repository without changing one checkout byte", () => {
    const untouched = snapshot(repo.checkout)
    expect(repo.json("attach")).toMatchObject({ code: 0, value: { state: "done", oid: first } })

    // The first verified receipt: every required check passed fresh on this exact revision, and the safe head moves.
    const verified = repo.json("verify", "HEAD")
    expect(verified.code).toBe(0)
    expect(verified.value).toMatchObject({
      state: "done",
      oid: first,
      issue: null,
      proof: { oid: first, cold: false, counts: { required: 2, passedFresh: 2, reused: 0, failed: 0, incomplete: 0 } }
    })
    const receipt = repo.json("inspect", first).value
    expect(receipt).toMatchObject({ oid: first, verification: "verified", proof: { oid: first }, blockers: [] })
    const passed = checksOf(receipt)
    expect(passed.map((check) => check.job).sort()).toEqual(["test", "test"])
    for (const check of passed) {
      expect(check.status).toBe("passed_fresh")
      expect(check.attempts).toEqual(expect.arrayContaining([expect.objectContaining({ status: "pass" })]))
    }
    const shown = repo.cli("status")
    expect(shown.code).toBe(0)
    expect(shown.stdout).toContain(
      `Safe head     ${first.slice(0, 8)}  verified · 2 passed fresh · 0 reused · 0 failed`
    )
    expect(changed(untouched, snapshot(repo.checkout))).toEqual([])
    expect(repo.git("status", "--porcelain")).toBe("")
  }, 120_000)

  it("P39 shows a job this host cannot run as blocked, never as passing, and keeps the safe head", () => {
    // A job for another operating system is blocked here: the verification stops blocked and nothing claims a pass.
    Fs.writeFileSync(
      Path.join(repo.checkout, ".github", "workflows", "ci.yml"),
      workflow({ test: hostRunner, foreign: foreignRunner })
    )
    repo.git("commit", "-q", "-a", "-m", "second")
    second = repo.git("rev-parse", "HEAD")
    const before = snapshot(repo.checkout)
    const blocked = repo.json("verify", "HEAD")
    expect(blocked.code).toBe(3)
    expect(blocked.value).toMatchObject({
      state: "blocked",
      oid: second,
      proof: null,
      issue: { code: "blocked_check", message: "A check of the revision cannot run here." }
    })
    const speculative = repo.cli("check", "--unsafe")
    expect(speculative.code).toBe(3)
    expect(speculative.stdout).toContain(`blocked) · ${second.slice(0, 8)} · A check of the revision cannot run here.`)
    expect(speculative.stdout).not.toMatch(/verified|passed/)

    const revision = repo.json("inspect", "HEAD").value
    expect(revision).toMatchObject({
      oid: second,
      proof: null,
      counts: { passedFresh: 0, reused: 0 },
      blockers: [{ code: "blocked_check", message: `runs_on:${foreignRunner}` }]
    })
    expect(revision["verification"]).not.toBe("verified")
    const checks = checksOf(revision)
    expect(checks.find((check) => check.job === "foreign")).toEqual({
      job: "foreign",
      status: "blocked",
      reason: `runs_on:${foreignRunner}`,
      attempts: []
    })
    expect(checks.filter((check) => check.status === "passed_fresh" || check.status === "reused")).toEqual([])
    const inspected = repo.cli("inspect", "HEAD").stdout
    expect(inspected).toMatch(new RegExp(`^  blocked +foreign · \\w+ · runs_on:${foreignRunner}$`, "m"))
    expect(inspected).toContain(`  Blocked  runs_on:${foreignRunner} Run smithers-ci on a ${foreignRunner} machine.`)
    expect(inspected).not.toMatch(/\bverified\b/)

    // The safe head stays on the verified revision; the blocked one is only the unsafe head.
    const status = repo.json("status")
    expect(status).toMatchObject({ code: 0, value: { unsafeHead: second, safeHead: { oid: first } } })
    statusJson = status.value
    statusText = repo.cli("status").stdout
    expect(statusText).toContain(`Unsafe head   ${second.slice(0, 8)}  speculative · integrated`)
    expect(statusText).toContain(`Safe head     ${first.slice(0, 8)}  verified`)
    expect(changed(before, snapshot(repo.checkout))).toEqual([])
    expect(repo.git("status", "--porcelain")).toBe("")
  }, 120_000)

  it("P39 status lists the blocked check of the unsafe head as a blocker, as the npm README promises", () => {
    expect(Fs.readFileSync(npmReadmePath, "utf8")).toContain("`status` shows the blocker")
    expect(statusJson).toMatchObject({ unsafeHead: second })
    expect(statusJson["blockers"]).toEqual([{
      code: "blocked_check",
      message: `runs_on:${foreignRunner}`,
      remedy: `Run smithers-ci on a ${foreignRunner} machine.`
    }])
    expect(statusText).toContain(
      `Blocked       runs_on:${foreignRunner} Run smithers-ci on a ${foreignRunner} machine.`
    )
  })
})

// ---------------------------------------------------------------------------------------------------------------
// The rollback drill
// ---------------------------------------------------------------------------------------------------------------

type Row = Record<string, unknown>
/** Every row of `table`, in insertion order, read without writing to the store. */
const rows = (database: string, table: string): ReadonlyArray<Row> => {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    return db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
  } finally {
    db.close()
  }
}

const jobsOf = (stateDir: string): ReadonlyArray<{ operation: string; pid: number }> => {
  const [line] = rows(Path.join(stateDir, "l2.sqlite"), "l2_factory_local")
  const facts = record(JSON.parse(String(record(line, "l2_factory_local")["facts"])), "facts")
  return list(facts["jobs"], "jobs").map((job) => {
    const entry = record(job, "job")
    return { operation: String(entry["operation"]), pid: Number(entry["pid"]) }
  })
}

const files = (root: string): ReadonlyMap<string, string> =>
  new Map(
    [...snapshot(root).entries()].filter(([, digest]) => digest.startsWith("file:"))
  )

/** `inspect` without its cursor, which counts every later event. */
const receiptOf = (revision: Json): Json => ({
  ...revision,
  checks: { ...record(revision["checks"], "checks"), asOf: null }
})

describe("P39 release: the rollback drill", () => {
  let repo: Repository
  let stateDir: string
  let l1: string
  let l2: string
  let good: string
  let slow: string
  let untouched: ReadonlyMap<string, string>
  let evidence: {
    readonly receipt: Json
    readonly proofs: ReadonlyArray<Row>
    readonly steps: ReadonlyArray<Row>
    readonly measurements: ReadonlyArray<Row>
    readonly blobs: ReadonlyMap<string, string>
  }

  beforeAll(() => {
    repo = repository("ledger", {
      "package.json": JSON.stringify({ name: "ledger", scripts: { test: "node check.js" } }),
      "check.js": "setTimeout(() => {}, Number(require(\"node:fs\").readFileSync(\"wait.txt\", \"utf8\")))\n",
      "wait.txt": "0\n"
    })
    good = repo.git("rev-parse", "HEAD")
  })

  it("P39 drains the job lease of a run whose process died, settling it interrupted and never passed", async () => {
    expect(repo.json("attach").code).toBe(0)
    expect(repo.json("verify", "HEAD")).toMatchObject({ code: 0, value: { state: "done", proof: { oid: good } } })

    // The evidence the drill must keep: the receipt, the L1 proofs, steps and blobs, and the measurements.
    stateDir = repo.stateDir()
    l1 = Path.join(stateDir, "l1", "l1.sqlite")
    l2 = Path.join(stateDir, "l2.sqlite")
    evidence = {
      receipt: receiptOf(repo.json("inspect", good).value),
      proofs: rows(l1, "l1_proof"),
      steps: rows(l1, "l1_step"),
      measurements: rows(l2, "l2_factory_measurement"),
      blobs: files(Path.join(stateDir, "l1", "blobs"))
    }
    expect(evidence.receipt).toMatchObject({ verification: "verified", proof: { oid: good } })
    expect(evidence.proofs).toHaveLength(1)
    expect(evidence.measurements.length).toBeGreaterThan(0)
    expect(evidence.blobs.size).toBeGreaterThan(0)

    // A run in flight holds a job lease under its process; the process then dies without settling it.
    Fs.writeFileSync(Path.join(repo.checkout, "wait.txt"), "15000\n")
    repo.git("commit", "-q", "-a", "-m", "slow")
    slow = repo.git("rev-parse", "HEAD")
    untouched = snapshot(repo.checkout)
    const running = spawn(process.execPath, [bin, "verify", "HEAD", "--json"], {
      cwd: repo.checkout,
      env: repo.env,
      stdio: "ignore"
    })
    const ended = new Promise<void>((resolve) => running.once("exit", () => resolve()))
    let leased: ReadonlyArray<{ operation: string; pid: number }> = []
    for (const started = Date.now(); leased.length === 0 && Date.now() - started < 60_000;) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      try {
        leased = jobsOf(stateDir)
      } catch {
        // The running process may hold the store's write lock; look again.
      }
    }
    expect(leased).toEqual([{ operation: expect.stringMatching(/^op_[0-9a-f]{8}_\d+$/), pid: running.pid }])
    const crashed = leased[0]!.operation
    expect(running.kill("SIGKILL")).toBe(true)
    await ended

    // Drain: the next process settles the dead run's lease as interrupted, never as a pass, and holds no lease.
    const drained = repo.json("op", crashed)
    expect(drained).toEqual({
      code: 4,
      value: expect.objectContaining({
        id: crashed,
        oid: slow,
        state: "unknown",
        proof: null,
        issue: expect.objectContaining({ code: "interrupted" })
      })
    })
    expect(jobsOf(stateDir)).toEqual([])
    const now = Date.now()
    expect(rows(l1, "l1_ref_lease").filter((lease) => Number(lease["expires"]) > now)).toEqual([])
  }, 120_000)

  it(
    "P39 pauses dispatch: settlement paused, the line detached, and every new run refused before it is recorded",
    () => {
      expect(repo.json("settings", "set", "--settlement", "paused")).toMatchObject({
        code: 0,
        value: { state: "done" }
      })
      expect(repo.json("settings").value).toMatchObject({ settlement: "paused" })
      const detached = repo.cli("detach")
      expect(detached.code).toBe(0)
      expect(detached.stdout).toMatch(
        /^Detached \(op_\w+ · done\) · private receipts kept · 0 checkout files modified$/m
      )
      const requests = rows(l2, "l2_factory_request")
      for (const run of [["verify", "HEAD"], ["check", "--unsafe"]]) {
        expect(repo.json(...run), run.join(" ")).toEqual({
          code: 3,
          value: expect.objectContaining({ code: "missing", message: "This repository is detached." })
        })
      }
      expect(rows(l2, "l2_factory_request")).toEqual(requests)
      expect(jobsOf(stateDir)).toEqual([])
      expect(repo.json("status").value).toMatchObject({ phase: "detached", safeHead: { oid: good }, lock: null })
    },
    120_000
  )

  it("P39 keeps the evidence recorded before the drill byte for byte, and the legacy commands still answer", () => {
    expect(receiptOf(repo.json("inspect", good).value)).toEqual(evidence.receipt)
    expect(rows(l1, "l1_proof")).toEqual(evidence.proofs)
    expect(rows(l1, "l1_step").slice(0, evidence.steps.length)).toEqual(evidence.steps)
    expect(rows(l2, "l2_factory_measurement").slice(0, evidence.measurements.length)).toEqual(evidence.measurements)
    const kept = files(Path.join(stateDir, "l1", "blobs"))
    expect([...evidence.blobs.entries()].filter(([path, digest]) => kept.get(path) !== digest)).toEqual([])

    // The legacy commands still answer, and the repository's own test job is where it was.
    const inventory = repo.cli("inventory", "--json")
    expect(inventory.code, inventory.stderr).toBe(0)
    expect(record(JSON.parse(inventory.stdout), "inventory")).toMatchObject({
      commit: slow,
      jobs: [{ id: "package.json:test", steps: [{ command: "npm run test" }] }]
    })
    expect(repo.cli("status", "0123456789abcdef0123456789abcdef", "--json")).toEqual({
      code: 2,
      stdout: "",
      stderr: `${JSON.stringify({ error: "No such benchmark in this checkout." })}\n`
    })
    expect(changed(untouched, snapshot(repo.checkout))).toEqual([])
    expect(repo.git("status", "--porcelain")).toBe("")
  }, 120_000)
})
