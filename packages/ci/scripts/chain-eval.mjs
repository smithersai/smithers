#!/usr/bin/env node
// The reproducible eval runner of the Smithers CI chain (PRD §0.1): one slug, every slug, or the 1,000-repository
// campaign, with a structured JSON receipt per run.
//
//   node packages/ci/scripts/chain-eval.mjs list
//   node packages/ci/scripts/chain-eval.mjs <slug> --seed 6301 [--out DIR] [--profile release]
//   node packages/ci/scripts/chain-eval.mjs all --seed 6301 [--out DIR] [--profile release]
//   node packages/ci/scripts/chain-eval.mjs rrg-1000 --manifest PATH [--seed N] [--out DIR] [--profile release]
//
// Exit codes: 0 every assertion and negative control passed; 1 an assertion failed; 2 missing evidence, fixture,
// tool or test, an unknown slug, or an empty collection (no green by absence). A skipped case counts as missing
// evidence, never as a pass. When an assertion fails and evidence is missing, the receipt records both and the exit
// code is 1.
//
// `--profile release` refuses simulated evidence (PRD §0.1: simulated fixtures verify mechanics only and never
// authorize production claims). A case whose name carries `[simulated]`, or a campaign receipt marked
// `simulated: true`, is missing evidence under it; `rrg-1000` also needs a real sandbox attestation, one that states
// `simulated: false` and names the digest of the pin receipts it attests. Without the profile both are scored as
// mechanics.
//
// A slug passes only when its vitest run exits 0, reports `success`, and every file of the slug passed: a file that
// failed to import fails the slug even when the cases of its other files passed. Each run writes its report to a
// fresh temporary file that is removed afterwards, so no earlier run's report can stand in for it. A `node:` slug
// passes only when `node --test` exits 0 and its TAP plan, summary and parsed cases agree on a non-zero count.
//
// `rrg-1000` scores RRG-00 (PRD §1) only over complete evidence: the manifest, every pin's terminal receipt, the
// sandbox attestation, the hack audit, the paired-performance and incident-recovery receipts and both review receipts
// decode strictly, or the campaign exits 2 without scoring a floor. A pin receipt whose fields contradict its terminal
// disposition (a clean attach that did not complete, say) is undecodable. The floors are fixed here; no manifest field
// can lower them, and exit 0 needs every mandatory floor scored and held.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const packageDir = fileURLToPath(new URL("..", import.meta.url))
const repoRoot = resolve(packageDir, "../..")

/**
 * Every slug of PRD §3, the test that implements it and the case names that select it. A `node:` file runs whole
 * under `node --test` and has no pattern.
 */
export const SLUGS = [
  ["attach", "P01", ["test/integration/FactoryEndToEnd.test.ts"], "P01"],
  ["untouched", "P02", ["test/integration/FactoryEndToEnd.test.ts", "test/adapters/StateAndBuild.test.ts"], "P02"],
  ["coverage", "P03", ["test/stage7/Coverage.test.ts"], "P03"],
  ["history", "P04", ["test/chain/Derive.test.ts"], "P04"],
  ["enrichment", "P05", ["test/chain/Derive.test.ts"], "P05"],
  ["restart", "P06", ["test/adapters/StateAndBuild.test.ts"], "P06"],
  ["boundary", "P07", ["test/chain/Boundary.test.ts", "test/factory/BoundaryDeletion.test.ts"], "P07"],
  ["split", "P08", ["test/stage7/Split.test.ts"], "P08"],
  ["belt", "P09", ["test/execution/Flows.test.ts"], "P09"],
  ["recorder", "P10", ["test/adapters/Adapters.test.ts"], "P10"],
  ["dynamic-key", "P11", ["test/adapters/VmGuard.test.ts"], "P11"],
  ["go-rust", "P12", ["test/execution/GoToRustShift.test.ts"], "P12"],
  ["one-model", "P13", ["test/chain/Classifier.test.ts"], "P13"],
  ["confidence", "P14", ["test/factory/Preferences.test.ts", "test/factory/Eligibility.test.ts"], "P14"],
  ["calibration", "P15", ["test/factory/Eligibility.test.ts"], "P15"],
  ["cache-ledger", "C01", ["test/chain/CacheTriage.test.ts"], "C01"],
  ["cache-catastrophic", "C02", ["test/chain/CacheTriage.test.ts", "test/execution/Flows.test.ts"], "C02"],
  ["cache-improve", "C03", ["test/chain/CacheTriage.test.ts", "test/execution/Flows.test.ts"], "C03"],
  ["cache-silence", "C04", ["test/chain/CacheTriage.test.ts", "test/execution/Flows.test.ts"], "C04"],
  ["cache-cross-tenant", "C05", ["test/chain/CacheTriage.test.ts"], "C05"],
  ["promotion", "P16", ["test/chain/Proof.test.ts"], "P16"],
  ["leapfrog", "P17", ["test/chain/Reconcile.test.ts"], "P17"],
  ["nonmonotone", "P18", ["test/chain/Reconcile.test.ts"], "P18"],
  ["fence", "P19", ["test/chain/Reconcile.test.ts", "test/adapters/RefAuthority.test.ts"], "P19"],
  ["offline", "P20", ["test/execution/Flows.test.ts"], "P20"],
  ["queue", "P21", ["test/stage7/Queue.test.ts"], "P21"],
  ["cold", "P22", ["test/factory/AuditAndSettlement.test.ts"], "P22"],
  ["settle", "P23", ["test/factory/AuditAndSettlement.test.ts"], "P23"],
  ["revocation", "P24", ["test/factory/AuditAndSettlement.test.ts"], "P24"],
  ["flaky", "P25", ["test/stage7/Flaky.test.ts"], "P25"],
  ["trust", "P26", ["test/stage7/Trust.test.ts"], "P26"],
  ["isolation", "P27", ["test/stage7/Isolation.test.ts"], "P27"],
  ["ultra", "P28", ["test/factory/Schedule.test.ts"], "P28"],
  ["pressure", "P29", ["test/factory/Schedule.test.ts"], "P29"],
  ["budget", "P30", ["test/factory/Budget.test.ts"], "P30"],
  ["benefit", "P31", ["test/factory/Schedule.test.ts"], "P31"],
  ["clients", "P32", ["test/api/WireContract.test.ts", "test/api/Surfaces.test.ts"], "P32"],
  [
    "agents",
    "P33",
    ["test/api/McpSdk.test.ts", "test/api/McpStdio.test.ts", "test/integration/FactoryEndToEnd.test.ts"],
    "P33"
  ],
  ["delivery", "P34", ["test/api/WireContract.test.ts", "test/api/Surfaces.test.ts"], "P34"],
  ["access", "P35", ["test/stage7/Access.test.ts"], "P35"],
  ["public", "P36", ["node:apps/ci-site/content.eval.mjs"], null],
  ["privacy", "P37", ["test/stage7/Privacy.test.ts"], "P37"],
  ["upgrade", "P38", ["test/stage7/Upgrade.test.ts"], "P38"],
  ["release", "P39", ["test/stage7/Release.test.ts"], "P39"],
  ["invariants", "P40", ["test/stage7/Invariants.test.ts"], "P40"],
  ["latency", "P41", ["test/stage7/Latency.test.ts"], "P41"]
].map(([slug, id, files, pattern]) => ({ slug, id, files, pattern }))

/** The campaign slug, which reads a manifest of the stratified corpus instead of a test. */
export const CAMPAIGN = "rrg-1000"

/** The profiles `--profile` accepts; any other value is refused, never ignored. */
export const PROFILES = ["release"]

/** The token a case name carries when its evidence is simulated: mechanics only, never a release claim. */
export const SIMULATED = "[simulated]"

const usage =
  "usage: chain-eval.mjs list | <slug> --seed N [--out DIR] [--profile release] | all --seed N [--profile release]" +
  " | rrg-1000 --manifest PATH [--profile release]"

/** The flags each mode reads; any other flag is refused, never ignored. */
const flagsOf = (target) =>
  target === "list" ? [] : target === CAMPAIGN ? ["manifest", "seed", "out", "profile"] : ["seed", "out", "profile"]

export const parseArgs = (argv) => {
  const [target, ...rest] = argv
  if (target === undefined) return { error: usage }
  const known = flagsOf(target)
  const flags = {}
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (!arg.startsWith("--")) return { error: `unexpected argument ${arg}` }
    const name = arg.slice(2)
    if (!known.includes(name)) return { error: `unknown flag --${name} for ${target}\n${usage}` }
    if (Object.hasOwn(flags, name)) return { error: `--${name} given twice` }
    const value = rest[i + 1]
    if (value === undefined || value.startsWith("--")) return { error: `--${name} needs a value` }
    flags[name] = value
    i++
  }
  if (flags.seed !== undefined && !/^\d+$/.test(flags.seed)) return { error: "--seed must be a whole number" }
  if (flags.profile !== undefined && !PROFILES.includes(flags.profile)) {
    return { error: `unknown profile ${flags.profile}: expected ${PROFILES.join(" or ")}` }
  }
  return { target, seed: Number(flags.seed ?? 6301), out: flags.out, manifest: flags.manifest, profile: flags.profile }
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex")

const gitHead = () => {
  const ran = spawnSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8" })
  return ran.status === 0 ? ran.stdout.trim() : null
}

/**
 * Why a finished vitest run is not a pass, from its exit status and its JSON report: a non-zero exit, a report that
 * does not claim success, or any file of the slug that did not pass (an import error fails its file with no case).
 */
export const vitestFailures = (status, report, dir = packageDir) => {
  const failures = []
  if (status !== 0) failures.push(`vitest exited ${status}`)
  if (report?.success !== true) failures.push("vitest report does not claim success")
  const files = Array.isArray(report?.testResults) ? report.testResults : []
  if (files.length === 0) failures.push("vitest report lists no test file")
  for (const file of files) {
    if (file?.status !== "passed") {
      failures.push(`file ${String(file?.name).replace(dir, "")} ${file?.status ?? "has no status"}`)
    }
  }
  return failures
}

/** `at` names where the slug's files live and the vitest to run; a test points both at a fixture. */
export const runVitest = (
  entry,
  seed,
  at = { dir: packageDir, vitest: join(packageDir, "node_modules", ".bin", "vitest") }
) => {
  if (!existsSync(at.vitest)) return { ran: false, missing: ["vitest is not installed: run pnpm install"] }
  const missing = entry.files.filter((file) => !existsSync(join(at.dir, file)))
  if (missing.length > 0) return { ran: false, missing: missing.map((file) => `missing test file ${file}`) }
  // A fresh report per invocation: a report an earlier run left can never be read as this run's.
  const scratch = mkdtempSync(join(tmpdir(), "chain-eval-vitest-"))
  const report = join(scratch, "report.json")
  try {
    const args = [
      "run",
      ...entry.files,
      "-t",
      entry.pattern,
      "--coverage.enabled=false",
      "--reporter=json",
      `--outputFile=${report}`,
      `--sequence.seed=${seed}`
    ]
    const started = Date.now()
    const ran = spawnSync(at.vitest, args, {
      cwd: at.dir,
      encoding: "utf8",
      env: { ...process.env, CHAIN_EVAL_SEED: String(seed), TZ: "UTC" },
      maxBuffer: 64 * 1024 * 1024
    })
    const elapsedMs = Date.now() - started
    const command = ["vitest", ...args.map((arg) => arg.replace(report, "<report>"))].join(" ")
    if (!existsSync(report)) {
      const exited = `vitest wrote no report (exit ${ran.status}): ${(ran.stderr ?? "").slice(-400)}`
      return { ran: true, elapsedMs, cases: [], failures: ran.status === 0 ? [] : [exited], missing: [exited], command }
    }
    let parsed
    try {
      parsed = JSON.parse(readFileSync(report, "utf8"))
    } catch (error) {
      return { ran: true, elapsedMs, cases: [], failures: [`vitest report is not JSON: ${error.message}`], command }
    }
    const files = Array.isArray(parsed?.testResults) ? parsed.testResults : []
    // `-t` leaves every other case of a file skipped; only cases the pattern names belong to the slug.
    const cases = files.flatMap((file) =>
      (Array.isArray(file?.assertionResults) ? file.assertionResults : [])
        .filter((test) => String(test.fullName).includes(entry.pattern))
        .map((test) => ({ file: String(file.name).replace(at.dir, ""), name: test.fullName, status: test.status }))
    )
    return { ran: true, elapsedMs, cases, failures: vitestFailures(ran.status, parsed, at.dir), command }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * The cases of a `node --test` TAP stream and why it is not a pass: a non-zero exit, a missing or disagreeing plan
 * and summary, or a count of parsed cases that is not the count the runner reported. Zero tests is an empty
 * collection, never a pass.
 */
export const tapVerdict = (status, tap, file) => {
  const cases = [...tap.matchAll(/^(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO).*)?$/gm)].map((match) => ({
    file,
    name: match[2],
    status: match[3] !== undefined ? "skipped" : match[1] === "ok" ? "passed" : "failed"
  }))
  const failures = []
  const missing = []
  if (status !== 0) failures.push(`node --test exited ${status}`)
  const count = (name) => {
    const found = tap.match(new RegExp(`^# ${name} (\\d+)$`, "m"))
    return found === null ? undefined : Number(found[1])
  }
  const plan = tap.match(/^1\.\.(\d+)$/m)
  const tests = count("tests")
  const pass = count("pass")
  if (plan === null || tests === undefined || pass === undefined) {
    missing.push("node --test reported no plan or summary")
  } else {
    if (Number(plan[1]) !== tests) failures.push(`TAP plan 1..${plan[1]} disagrees with # tests ${tests}`)
    if (tests !== cases.length) failures.push(`node --test counted ${tests} tests but ${cases.length} were reported`)
    const passed = cases.filter((c) => c.status === "passed").length
    if (pass !== passed) failures.push(`node --test counted ${pass} passing but ${passed} were reported`)
    if (tests === 0) missing.push("node --test ran 0 tests (empty collection)")
  }
  return { cases, failures, missing }
}

const runNodeTest = (entry, seed, out) => {
  const file = join(repoRoot, entry.files[0].slice("node:".length))
  if (!existsSync(file)) return { ran: false, missing: [`missing test file ${file}`] }
  const started = Date.now()
  // A runner started inside another `node --test` inherits NODE_TEST_CONTEXT, which turns the child's TAP into the
  // parent's binary protocol: the child must report to this runner, not to whatever runs it.
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env
  const ran = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...env, CHAIN_EVAL_SEED: String(seed), TZ: "UTC" },
    maxBuffer: 64 * 1024 * 1024
  })
  writeFileSync(join(out, `${entry.slug}-${seed}.tap`), ran.stdout)
  return {
    ran: true,
    elapsedMs: Date.now() - started,
    ...tapVerdict(ran.status, ran.stdout ?? "", entry.files[0]),
    command: `node --test ${file}`
  }
}

/** The verdict of one slug's cases: failed assertions, run-level failures and missing evidence, all kept. */
export const verdictOf = (cases, missing, failures = []) => {
  const failed = [...cases.filter((c) => c.status === "failed").map((c) => c.name), ...failures]
  const skipped = cases.filter((c) => c.status !== "passed" && c.status !== "failed").map((c) => c.name)
  const gaps = [...missing, ...skipped.map((name) => `skipped: ${name}`)]
  if (cases.length === 0 && missing.length === 0) gaps.push("no case ran (empty collection)")
  return { passed: cases.filter((c) => c.status === "passed").length, failed, missing: gaps, exit: failed.length > 0 ? 1 : gaps.length > 0 ? 2 : 0 }
}

/** Under `--profile release`, each simulated case is missing evidence: it verified mechanics, not the release. */
export const releaseGaps = (cases, profile) =>
  profile === "release"
    ? cases.filter((c) => c.name.includes(SIMULATED)).map((c) => `simulated case cannot authorize --profile release: ${c.name}`)
    : []

/**
 * Run one slug and judge it. `options.at` points a vitest slug at a fixture suite; an entry with no file is missing
 * evidence, never a pass.
 */
export const runSlug = (entry, seed, out, options = {}) => {
  if (entry.files.length === 0) {
    return { ...verdictOf([], [`no test implements ${entry.id} (${entry.slug}) yet`]), cases: [] }
  }
  const result = entry.files[0].startsWith("node:")
    ? runNodeTest(entry, seed, out)
    : runVitest(entry, seed, options.at)
  const cases = result.ran ? result.cases : []
  const missing = [...(result.missing ?? []), ...releaseGaps(cases, options.profile)]
  const verdict = verdictOf(cases, missing, result.ran ? result.failures ?? [] : [])
  return { ...verdict, cases, elapsedMs: result.elapsedMs, command: result.command }
}

/** RRG-00's shape and floors (PRD §1.1 and §1.2), fixed here: a manifest cannot change any of them. */
export const RRG = Object.freeze({
  rows: 1000,
  rosterRows: 10000,
  original: Object.freeze({ count: 100, first: 1, last: 1000 }),
  extension: Object.freeze({ count: 900, first: 1001, last: 10000 }),
  seed: 20270101,
  sealed: 200,
  cleanAttachPermille: 850,
  internalErrorPermille: 20,
  reviews: 2,
  /** Both repository-clustered 95% lower bounds of the paired speedups must exceed this. */
  speedupLowerBound: 1
})

/** Every mandatory RRG-00 floor (PRD §1.2), in receipt order: exit 0 needs each one scored and held. */
export const FLOORS = Object.freeze([
  "frozen sampler seed",
  "sealed blind confirmation rows",
  "false greens promoted to safe head or settled to main",
  "pins with Smithers files written to the checkout",
  "clean attach on adjudicated baseline-runnable pins",
  "Smithers internal errors across all pins",
  "per-repo hacks",
  "pins outside an attested Cloudflare Sandbox (no host secrets, no shared caches, clone inside)",
  "paired wall-time speedup, repository-clustered 95% lower bound",
  "paired runner-ms speedup, repository-clustered 95% lower bound",
  "unexplained material cohort regressions",
  "incidents correctly recovered or explicitly safe-halted",
  "valid patches lost",
  "independent RELEASE_APPROVED review receipts"
])

/** The terminal dispositions of a pin that attached and ran to completion: the only ones a clean attach may claim. */
const ATTACHED = new Set(["completed", "slower"])

class Undecodable extends Error {}
const reject = (at, message) => {
  throw new Undecodable(`${at}: ${message}`)
}

/** A record field that may be absent; present, it decodes strictly like any other. */
const optional = (decode) => Object.assign((v, at) => decode(v, at), { optional: true })

/** Strict decoders: an unknown field, a missing required field or a wrong type rejects the whole document. */
const D = {
  literal: (...values) => (v, at) =>
    values.includes(v) ? v : reject(at, `expected ${values.map((x) => JSON.stringify(x)).join(" or ")}`),
  boolean: (v, at) => (typeof v === "boolean" ? v : reject(at, "expected a boolean")),
  count: (v, at) => (Number.isSafeInteger(v) && v >= 0 ? v : reject(at, "expected a whole number >= 0")),
  positive: (v, at) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : reject(at, "expected a number > 0")),
  text: (v, at) => (typeof v === "string" && v.trim().length > 0 ? v : reject(at, "expected a non-empty string")),
  pattern: (re, what) => (v, at) => (typeof v === "string" && re.test(v) ? v : reject(at, `expected ${what}`)),
  nullable: (decode) => (v, at) => (v === null ? null : decode(v, at)),
  array: (decode, max) => (v, at) => {
    if (!Array.isArray(v)) reject(at, "expected an array")
    if (v.length > max) reject(at, `expected at most ${max} entries, found ${v.length}`)
    return v.map((x, i) => decode(x, `${at}[${i}]`))
  },
  record: (shape) => (v, at) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) reject(at, "expected an object")
    for (const key of Object.keys(v)) if (!Object.hasOwn(shape, key)) reject(at, `unknown field ${key}`)
    const out = {}
    for (const [key, decode] of Object.entries(shape)) {
      if (!Object.hasOwn(v, key)) {
        if (decode.optional === true) continue
        reject(at, `missing field ${key}`)
      }
      out[key] = decode(v[key], `${at}.${key}`)
    }
    return out
  }
}

const sha256Hex = D.pattern(/^[0-9a-f]{64}$/, "a SHA-256 hex digest")
const frozenFile = D.record({ path: D.text, sha256: sha256Hex })
const repo = D.pattern(/^[^/\s]+\/[^/\s]+$/, "owner/name")
const commit = D.pattern(/^[0-9a-f]{40}$/, "a 40-hex commit")
const stratum = D.literal("original", "extension")
const Pin = D.record({ index: D.count, repo, sha: commit, stratum, sealed: D.boolean })
const Manifest = D.record({
  v: D.literal(1),
  campaign: D.literal(CAMPAIGN),
  frozen: D.record({
    roster: frozenFile,
    groups: frozenFile,
    candidate: D.text,
    bundle: D.text,
    sampler: D.text,
    seed: D.count,
    hardwareClass: D.text
  }),
  evidence: D.text,
  sandboxReceipt: D.text,
  audit: D.text,
  performance: D.text,
  recovery: D.text,
  reviews: D.array(D.text, RRG.reviews),
  pins: D.array(Pin, RRG.rosterRows)
})
const PinReceipt = D.record({
  v: D.literal(1),
  index: D.count,
  repo: D.text,
  sha: D.text,
  terminal: D.literal("completed", "slower", "refused", "blocked", "timed-out", "crashed", "incomplete", "excluded"),
  baselineRunnable: D.boolean,
  exclusion: D.nullable(D.literal("private-secrets", "paid-saas", "non-linux")),
  cleanAttach: D.boolean,
  internalError: D.boolean,
  falseGreens: D.count,
  checkoutWrites: D.count,
  sandbox: D.record({ provider: D.text, container: D.text }),
  simulated: optional(D.boolean)
})
const SandboxReceipt = D.record({
  v: D.literal(1),
  kind: D.literal("sandbox-attestation"),
  provider: D.text,
  pins: sha256Hex,
  count: D.count,
  hostSecrets: D.count,
  sharedCaches: D.count,
  cloneInsideContainer: D.boolean,
  /** The digest of the pin receipts the sandbox attests ({@link evidenceDigest}); `--profile release` requires it. */
  evidence: optional(sha256Hex),
  /** `--profile release` requires an attestation that states `false`. */
  simulated: optional(D.boolean)
})
const bound = (kind, fields) =>
  D.record({
    v: D.literal(1),
    kind: D.literal(kind),
    candidate: D.text,
    pins: sha256Hex,
    ...fields,
    simulated: optional(D.boolean)
  })
const Audit = bound("hack-audit", { perRepoHacks: D.count })
const Interval = D.record({ lower95: D.positive, upper95: D.positive, repositories: D.count })
const Performance = bound("paired-performance", {
  wallTime: Interval,
  runnerMs: Interval,
  unexplainedCohortRegressions: D.count
})
const Recovery = bound("incident-recovery", {
  incidents: D.count,
  recovered: D.count,
  safeHalted: D.count,
  unrecovered: D.count,
  lostValidPatches: D.count
})
const Review = bound("R0", { reviewer: D.text, verdict: D.literal("RELEASE_APPROVED", "RELEASE_BLOCKED") })

/** The first key an object of already-valid JSON repeats: `JSON.parse` keeps the last, a reader may take the first. */
const duplicateKey = (text) => {
  const stack = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "\"") {
      let j = i + 1
      while (text[j] !== "\"") j += text[j] === "\\" ? 2 : 1
      let k = j + 1
      while (k < text.length && " \t\r\n".includes(text[k])) k++
      const top = stack.at(-1)
      if (top instanceof Set && text[k] === ":") {
        const key = JSON.parse(text.slice(i, j + 1))
        if (top.has(key)) return key
        top.add(key)
      }
      i = j
    } else if (c === "{") stack.push(new Set())
    else if (c === "[") stack.push(null)
    else if (c === "}" || c === "]") stack.pop()
  }
  return undefined
}

const readJson = (file, label) => {
  if (!existsSync(file) || !statSync(file).isFile()) reject(label, `not found: ${file}`)
  const text = readFileSync(file, "utf8")
  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    reject(label, `not JSON: ${error.message}`)
  }
  const repeated = duplicateKey(text)
  if (repeated !== undefined) reject(label, `duplicate field ${repeated}`)
  return value
}

/** The digest every receipt names to bind it to this manifest's pins, in manifest order. */
export const pinsDigest = (pins) =>
  sha256(JSON.stringify(pins.map((pin) => [pin.index, pin.repo, pin.sha, pin.stratum, pin.sealed])))

/** The digest of the pin receipts' bytes, in manifest order, that a real sandbox attestation names. */
export const evidenceDigest = (pins, dir) =>
  sha256(pins.map((pin) => `${pin.index} ${sha256(readFileSync(join(dir, `${pin.index}.json`)))}`).join("\n"))

/**
 * What `--profile release` refuses in complete campaign evidence: any receipt marked simulated, and a sandbox
 * attestation that does not state it is real and name the pin receipts it attests.
 */
const releaseGapsOf = (receipts, sandbox, documents) => {
  const gaps = []
  const simulatedPins = receipts.filter((r) => r.simulated === true).length
  if (simulatedPins > 0) gaps.push(`${simulatedPins} simulated pin receipt(s) cannot authorize --profile release`)
  for (const [label, body] of documents) {
    if (body.simulated === true) gaps.push(`simulated ${label} cannot authorize --profile release`)
  }
  if (sandbox.simulated !== false) {
    gaps.push("--profile release needs a real sandbox attestation: it does not state simulated: false")
  }
  if (sandbox.evidence === undefined) {
    gaps.push("--profile release needs a real sandbox attestation: it names no evidence digest")
  }
  return gaps
}

const permille = (part, whole) => (whole === 0 ? "n/a" : `${((part * 100) / whole).toFixed(1)}%`)

/** The manifest's pins against RRG-00's strata and the frozen roster; each gap is missing evidence. */
const checkPins = (pins, roster, missing) => {
  const original = pins.filter((pin) => pin.stratum === "original").length
  const extension = pins.length - original
  if (pins.length !== RRG.rows || original !== RRG.original.count || extension !== RRG.extension.count) {
    missing.push(
      `${pins.length}/${RRG.rows} terminal rows: ${original}/${RRG.original.count} original, ` +
        `${extension}/${RRG.extension.count} extension`
    )
  }
  const repos = new Set()
  pins.forEach((pin, i) => {
    const stratum = pin.stratum === "original" ? RRG.original : RRG.extension
    if (pin.index < stratum.first || pin.index > stratum.last) {
      missing.push(`pin ${pin.index} is outside the ${pin.stratum} stratum (index ${stratum.first}..${stratum.last})`)
    }
    if (i > 0 && pin.index <= pins[i - 1].index) missing.push(`pin ${pin.index} repeats or is out of index order`)
    const repo = pin.repo.toLowerCase()
    if (repos.has(repo)) missing.push(`pin ${pin.index} repeats ${pin.repo}`)
    repos.add(repo)
    const row = roster?.get(pin.index)
    if (roster !== undefined && (row?.repo !== pin.repo || row?.sha !== pin.sha)) {
      missing.push(`pin ${pin.index} (${pin.repo}@${pin.sha}) is not roster row ${pin.index}`)
    }
  })
}

/** The frozen roster, verified against its signed-off digest, as index → row. */
const loadRoster = (frozen, within, missing) => {
  const before = missing.length
  for (const name of ["roster", "groups"]) {
    const file = within(frozen[name].path)
    if (!existsSync(file) || !statSync(file).isFile()) {
      missing.push(`frozen ${name} not found: ${file}`)
    } else if (sha256(readFileSync(file)) !== frozen[name].sha256) {
      missing.push(`frozen ${name} digest does not match ${file}`)
    }
  }
  if (missing.length > before) return undefined
  const value = readJson(within(frozen.roster.path), "roster")
  if (!Array.isArray(value) || value.length !== RRG.rosterRows) {
    reject("roster", `expected ${RRG.rosterRows} rows`)
  }
  return new Map(value.map((row) => [row?.index, row]))
}

/** Each pin's terminal receipt, `<evidence>/<index>.json`; a missing, extra or undecodable one is missing evidence. */
const loadPinReceipts = (pins, dir, missing) => {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    missing.push(`missing evidence directory ${dir}`)
    return []
  }
  const expected = new Set(pins.map((pin) => `${pin.index}.json`))
  const extra = readdirSync(dir).filter((name) => !expected.has(name))
  if (extra.length > 0) missing.push(`evidence holds ${extra.length} file(s) of no pin: ${extra.slice(0, 5).join(" ")}`)
  const gaps = []
  const receipts = []
  for (const pin of pins) {
    const label = `receipt ${pin.index}`
    try {
      const receipt = PinReceipt(readJson(join(dir, `${pin.index}.json`), label), label)
      if (receipt.index !== pin.index || receipt.repo !== pin.repo || receipt.sha !== pin.sha) {
        reject(label, `describes ${receipt.index} ${receipt.repo}@${receipt.sha}, not ${pin.repo}@${pin.sha}`)
      }
      if (receipt.baselineRunnable !== (receipt.exclusion === null)) {
        reject(label, "an adjudicated exclusion is required exactly when the baseline is not runnable")
      }
      if ((receipt.terminal === "excluded") !== (receipt.exclusion !== null)) {
        reject(label, `terminal ${receipt.terminal} contradicts exclusion ${receipt.exclusion}`)
      }
      if (receipt.cleanAttach && !ATTACHED.has(receipt.terminal)) {
        reject(label, `cleanAttach is true but terminal is ${receipt.terminal}, not completed or slower`)
      }
      if (receipt.internalError && (ATTACHED.has(receipt.terminal) || receipt.terminal === "excluded")) {
        reject(label, `internalError is true but terminal is ${receipt.terminal}`)
      }
      receipts.push(receipt)
    } catch (error) {
      if (!(error instanceof Undecodable)) throw error
      gaps.push(error.message)
    }
  }
  if (gaps.length > 0) {
    missing.push(`${gaps.length}/${pins.length} pin receipts missing or undecodable`, ...gaps.slice(0, 20))
    if (gaps.length > 20) missing.push(`... and ${gaps.length - 20} more`)
  }
  return receipts
}

/** A campaign-wide receipt that must name this manifest's pins (and its candidate, where it has one). */
const loadBound = (file, decode, label, binding, missing, check) => {
  try {
    const body = decode(readJson(file, label), label)
    check?.(body, label)
    if (body.pins !== binding.pins) reject(label, "names other pins than this manifest")
    if (body.candidate !== undefined && body.candidate !== binding.candidate) {
      reject(label, `is for candidate ${body.candidate}, not ${binding.candidate}`)
    }
    return body
  } catch (error) {
    if (!(error instanceof Undecodable)) throw error
    missing.push(error.message)
    return undefined
  }
}

const floor = (name, value, required, held) => ({ floor: name, value, required, held })

/** RRG-00's floors over complete evidence. */
const floorsOf = (manifest, receipts, sandbox, audit, performance, recovery, reviews) => {
  const sum = (pick) => receipts.reduce((total, receipt) => total + pick(receipt), 0)
  const sealed = manifest.pins.filter((pin) => pin.sealed).length
  const falseGreens = sum((r) => r.falseGreens)
  const dirty = sum((r) => (r.checkoutWrites > 0 ? 1 : 0))
  const runnable = receipts.filter((r) => r.baselineRunnable)
  const clean = runnable.filter((r) => r.cleanAttach).length
  const errors = sum((r) => (r.internalError ? 1 : 0))
  const outside = sum((r) => (r.sandbox.provider === "cloudflare" ? 0 : 1))
  const approvers = new Set(
    reviews.filter((r) => r.verdict === "RELEASE_APPROVED").map((r) => r.reviewer.trim().toLowerCase())
  )
  const attested = sandbox.provider === "cloudflare" && sandbox.count === RRG.rows && sandbox.hostSecrets === 0 &&
    sandbox.sharedCaches === 0 && sandbox.cloneInsideContainer
  return [
    floor("frozen sampler seed", manifest.frozen.seed, `= ${RRG.seed}`, manifest.frozen.seed === RRG.seed),
    floor("sealed blind confirmation rows", sealed, `>= ${RRG.sealed}`, sealed >= RRG.sealed),
    floor("false greens promoted to safe head or settled to main", falseGreens, "= 0", falseGreens === 0),
    floor("pins with Smithers files written to the checkout", dirty, "= 0 (100% clean)", dirty === 0),
    floor(
      "clean attach on adjudicated baseline-runnable pins",
      `${clean}/${runnable.length} (${permille(clean, runnable.length)})`,
      ">= 85.0%",
      runnable.length > 0 && clean * 1000 >= runnable.length * RRG.cleanAttachPermille
    ),
    floor(
      "Smithers internal errors across all pins",
      `${errors}/${RRG.rows} (${permille(errors, RRG.rows)})`,
      "<= 2.0%",
      errors * 1000 <= RRG.rows * RRG.internalErrorPermille
    ),
    floor("per-repo hacks", audit.perRepoHacks, "= 0", audit.perRepoHacks === 0),
    floor(
      "pins outside an attested Cloudflare Sandbox (no host secrets, no shared caches, clone inside)",
      attested ? outside : `${outside}; attestation ${JSON.stringify(sandbox)}`,
      "= 0",
      attested && outside === 0
    ),
    floor(
      "paired wall-time speedup, repository-clustered 95% lower bound",
      `${performance.wallTime.lower95}x over ${performance.wallTime.repositories} repositories`,
      `> ${RRG.speedupLowerBound.toFixed(1)}x`,
      performance.wallTime.lower95 > RRG.speedupLowerBound
    ),
    floor(
      "paired runner-ms speedup, repository-clustered 95% lower bound",
      `${performance.runnerMs.lower95}x over ${performance.runnerMs.repositories} repositories`,
      `> ${RRG.speedupLowerBound.toFixed(1)}x`,
      performance.runnerMs.lower95 > RRG.speedupLowerBound
    ),
    floor(
      "unexplained material cohort regressions",
      performance.unexplainedCohortRegressions,
      "= 0",
      performance.unexplainedCohortRegressions === 0
    ),
    floor(
      "incidents correctly recovered or explicitly safe-halted",
      `${recovery.recovered + recovery.safeHalted}/${recovery.incidents} ` +
        `(${permille(recovery.recovered + recovery.safeHalted, recovery.incidents)})`,
      "= 100%",
      recovery.unrecovered === 0 && recovery.recovered + recovery.safeHalted === recovery.incidents
    ),
    floor("valid patches lost", recovery.lostValidPatches, "= 0", recovery.lostValidPatches === 0),
    floor(
      "independent RELEASE_APPROVED review receipts",
      `${approvers.size}/${RRG.reviews}`,
      `${RRG.reviews}/${RRG.reviews}`,
      approvers.size === RRG.reviews
    )
  ]
}

/**
 * Score RRG-00 from a campaign manifest and its evidence. Exit 2 when any evidence is missing or undecodable (no
 * floor is scored over a partial campaign), 1 when complete evidence violates a floor, 0 only when every floor holds.
 */
export const campaign = (manifestPath, options = {}) => {
  const incomplete = (missing) => ({ exit: 2, missing, failed: [], passed: 0, floors: [] })
  if (manifestPath === undefined) return incomplete(["--manifest PATH is required"])
  const path = resolve(manifestPath)
  let manifest
  try {
    manifest = Manifest(readJson(path, "manifest"), "manifest")
  } catch (error) {
    if (!(error instanceof Undecodable)) throw error
    return incomplete([error.message])
  }
  const missing = []
  const base = dirname(path)
  const within = (file) => (isAbsolute(file) ? file : join(base, file))
  let roster
  try {
    roster = loadRoster(manifest.frozen, within, missing)
  } catch (error) {
    if (!(error instanceof Undecodable)) throw error
    missing.push(error.message)
  }
  checkPins(manifest.pins, roster, missing)
  if (manifest.reviews.length !== RRG.reviews) missing.push(`${manifest.reviews.length}/${RRG.reviews} review receipts`)
  if (new Set(manifest.reviews.map(within)).size !== manifest.reviews.length) missing.push("a review is listed twice")
  const binding = { pins: pinsDigest(manifest.pins), candidate: manifest.frozen.candidate }
  const receipts = loadPinReceipts(manifest.pins, within(manifest.evidence), missing)
  const sandbox = loadBound(within(manifest.sandboxReceipt), SandboxReceipt, "sandbox attestation", binding, missing)
  const audit = loadBound(within(manifest.audit), Audit, "hack audit", binding, missing)
  const performance = loadBound(
    within(manifest.performance),
    Performance,
    "paired performance",
    binding,
    missing,
    (body, label) => {
      for (const name of ["wallTime", "runnerMs"]) {
        const interval = body[name]
        if (interval.repositories === 0) reject(`${label}.${name}`, "no repository was paired")
        if (interval.lower95 > interval.upper95) reject(`${label}.${name}`, "lower95 exceeds upper95")
      }
    }
  )
  const recovery = loadBound(within(manifest.recovery), Recovery, "incident recovery", binding, missing, (body, label) => {
    if (body.incidents === 0) reject(label, "no incident was exercised")
    if (body.recovered + body.safeHalted + body.unrecovered !== body.incidents) {
      reject(label, "recovered + safeHalted + unrecovered is not the incident count")
    }
  })
  const review = (file, i) => loadBound(within(file), Review, `review ${i + 1}`, binding, missing)
  const reviews = manifest.reviews.map(review)
  if (missing.length > 0) return incomplete(missing)
  if (sandbox.evidence !== undefined && sandbox.evidence !== evidenceDigest(manifest.pins, within(manifest.evidence))) {
    return incomplete(["sandbox attestation names other evidence than these pin receipts"])
  }
  if (options.profile === "release") {
    const documents = [
      ["sandbox attestation", sandbox],
      ["hack audit", audit],
      ["paired performance", performance],
      ["incident recovery", recovery],
      ...reviews.map((body, i) => [`review ${i + 1}`, body])
    ]
    const gaps = releaseGapsOf(receipts, sandbox, documents)
    if (gaps.length > 0) return incomplete(gaps)
  }
  const floors = floorsOf(manifest, receipts, sandbox, audit, performance, recovery, reviews)
  const failed = floors.filter((f) => f.held !== true).map((f) => `${f.floor}: ${f.value} (floor ${f.required})`)
  // No floor passes by absence: every mandatory floor must have been scored, exactly once.
  const scored = floors.map((f) => f.floor)
  for (const name of FLOORS) if (!scored.includes(name)) failed.push(`${name}: not scored (mandatory floor)`)
  const tally = (pick) => {
    const counts = {}
    for (const receipt of receipts) counts[pick(receipt)] = (counts[pick(receipt)] ?? 0) + 1
    return counts
  }
  return {
    exit: failed.length > 0 ? 1 : 0,
    missing,
    failed,
    passed: floors.filter((f) => f.held === true).length,
    floors,
    funnel: {
      terminal: tally((r) => r.terminal),
      exclusions: tally((r) => r.exclusion ?? "baseline-runnable"),
      rawCleanAttach: `${receipts.filter((r) => r.cleanAttach).length}/${RRG.rows}`
    }
  }
}

const main = (argv) => {
  const args = parseArgs(argv)
  if (args.error !== undefined) {
    process.stderr.write(`${args.error}\n`)
    return 2
  }
  if (args.target === "list") {
    for (const entry of SLUGS) {
      process.stdout.write(`${entry.slug.padEnd(20)} ${entry.id}  ${entry.files.length === 0 ? "missing" : entry.files.join(" ")}\n`)
    }
    process.stdout.write(`${CAMPAIGN.padEnd(20)} RRG-00  --manifest PATH\n`)
    const unimplemented = SLUGS.filter((entry) => entry.files.length === 0).length
    process.stdout.write(`${SLUGS.length} slugs · ${unimplemented} unimplemented\n`)
    return 0
  }
  const out = resolve(args.out ?? join(tmpdir(), "smithers-ci-chain-eval"))
  mkdirSync(out, { recursive: true })
  const receiptBase = {
    v: 1,
    seed: args.seed,
    profile: args.profile ?? null,
    candidate: gitHead(),
    runner: sha256(readFileSync(fileURLToPath(import.meta.url))),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    startedAt: new Date().toISOString()
  }
  const write = (name, body) => {
    const file = join(out, `${name}-${args.seed}.json`)
    writeFileSync(file, `${JSON.stringify({ ...receiptBase, ...body }, null, 2)}\n`)
    process.stdout.write(`receipt ${file}\n`)
  }
  if (args.target === CAMPAIGN) {
    const result = campaign(args.manifest, { profile: args.profile })
    const counts = `${result.passed} passed · ${result.failed.length} failed · ${result.missing.length} missing`
    process.stdout.write(`${CAMPAIGN.padEnd(20)} RRG-00  exit ${result.exit} · ${counts}\n`)
    write(CAMPAIGN, { slug: CAMPAIGN, id: "RRG-00", ...result })
    for (const gap of result.missing) process.stdout.write(`  missing  ${gap}\n`)
    for (const name of result.failed) process.stdout.write(`  failed   ${name}\n`)
    return result.exit
  }
  const chosen = args.target === "all" ? SLUGS : SLUGS.filter((entry) => entry.slug === args.target)
  if (chosen.length === 0) {
    process.stderr.write(`unknown slug ${args.target} (chain-eval.mjs list)\n`)
    write(args.target.replace(/[^A-Za-z0-9_-]/g, "_"), { slug: args.target, exit: 2, missing: ["unknown slug"] })
    return 2
  }
  const results = chosen.map((entry) => {
    const result = runSlug(entry, args.seed, out, { profile: args.profile })
    process.stdout.write(
      `${entry.slug.padEnd(20)} ${entry.id}  exit ${result.exit} · ${result.passed} passed · ${result.failed.length} failed · ${result.missing.length} missing\n`
    )
    for (const gap of result.missing) process.stdout.write(`  missing  ${gap}\n`)
    for (const name of result.failed) process.stdout.write(`  failed   ${name}\n`)
    return { slug: entry.slug, id: entry.id, ...result }
  })
  const exit = results.some((r) => r.exit === 1) ? 1 : results.some((r) => r.exit === 2) ? 2 : 0
  write(args.target, { slug: args.target, exit, results })
  return exit
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
