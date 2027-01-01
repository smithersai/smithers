/**
 * The `rrg-1000` campaign of the real `scripts/chain-eval.mjs`, spawned over synthetic campaigns written to a
 * temporary directory: the RRG-00 floors are fixed in the script, so a short, partial, contradictory or undecodable
 * campaign exits 2, a complete one that violates a floor exits 1, and only a complete one that holds every mandatory
 * floor exits 0. `--profile release` also refuses simulated receipts and an unattested sandbox. The slug runner's
 * vitest judgment runs the real vitest over fixture files; its `node --test` judgment checks the TAP counts; every
 * slug of PRD §3 names its test, and an entry with none or an unknown slug is missing evidence.
 */

import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
const evalRunner = fileURLToPath(new URL("../../scripts/chain-eval.mjs", import.meta.url))
const packageDir = fileURLToPath(new URL("../..", import.meta.url))

interface SlugEntry {
  readonly slug: string
  readonly id: string
  readonly files: ReadonlyArray<string>
  readonly pattern: string | null
}
interface Case {
  readonly name: string
  readonly status: string
}
interface VitestRun {
  readonly ran: boolean
  readonly cases?: ReadonlyArray<{ readonly name: string; readonly status: string }>
  readonly failures?: ReadonlyArray<string>
  readonly missing?: ReadonlyArray<string>
}
interface Verdict {
  readonly exit: number
  readonly failed: ReadonlyArray<string>
  readonly missing: ReadonlyArray<string>
}
interface Parsed {
  readonly error?: string
  readonly target?: string
  readonly profile?: string
}
/** The runner's exports: a plain ES module with no declarations, loaded as what it is. */
interface ChainEvalModule {
  readonly FLOORS: ReadonlyArray<string>
  readonly SLUGS: ReadonlyArray<SlugEntry>
  readonly SIMULATED: string
  readonly campaign: (
    manifest: string,
    options?: { readonly profile?: string }
  ) => Verdict & { readonly passed: number }
  readonly evidenceDigest: (pins: ReadonlyArray<Pin>, dir: string) => string
  readonly parseArgs: (argv: ReadonlyArray<string>) => Parsed
  readonly runSlug: (
    entry: SlugEntry,
    seed: number,
    out: string,
    options?: { readonly profile?: string; readonly at?: { readonly dir: string; readonly vitest: string } }
  ) => Verdict & { readonly passed: number; readonly cases: ReadonlyArray<Case> }
  readonly releaseGaps: (cases: ReadonlyArray<Case>, profile: string | undefined) => ReadonlyArray<string>
  readonly tapVerdict: (
    status: number | null,
    tap: string,
    file: string
  ) => {
    readonly cases: ReadonlyArray<Case>
    readonly failures: ReadonlyArray<string>
    readonly missing: ReadonlyArray<string>
  }
  readonly runVitest: (
    entry: SlugEntry,
    seed: number,
    at: { readonly dir: string; readonly vitest: string }
  ) => VitestRun
  readonly vitestFailures: (status: number | null, report: unknown, dir?: string) => ReadonlyArray<string>
  readonly verdictOf: (
    cases: ReadonlyArray<{ readonly name: string; readonly status: string }>,
    missing: ReadonlyArray<string>,
    failures?: ReadonlyArray<string>
  ) => Verdict
}
const ChainEval: ChainEvalModule = await import(new URL("../../scripts/chain-eval.mjs", import.meta.url).href)

const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex")
const commitOf = (index: number) => sha256(`commit ${index}`).slice(0, 40)
const repoOf = (index: number) => `owner${index}/repo${index}`

interface Pin {
  readonly index: number
  readonly repo: string
  readonly sha: string
  readonly stratum: "original" | "extension"
  readonly sealed: boolean
}
type Json = Record<string, unknown>

/** 100 original pins from index 1..1000 and 900 extension pins from 1001..10000; every fifth is sealed (200). */
const allPins: ReadonlyArray<Pin> = Array.from({ length: 1000 }, (_, position) => {
  const index = position < 100 ? 1 + position * 10 : 1001 + (position - 100) * 10
  return {
    index,
    repo: repoOf(index),
    sha: commitOf(index),
    stratum: position < 100 ? "original" : "extension",
    sealed: position % 5 === 0
  }
})

/**
 * A pin's terminal receipt, holding every floor with no room to spare on internal errors: 50 pins are adjudicated
 * not baseline-runnable, 100 refuse, 20 crash on a Smithers error (2.0% of 1,000), so clean attach is 830/950.
 */
const receiptOf = (pin: Pin, position: number): Json => ({
  v: 1,
  index: pin.index,
  repo: pin.repo,
  sha: pin.sha,
  terminal: position < 50 ? "excluded" : position < 150 ? "refused" : position < 170 ? "crashed" : "completed",
  baselineRunnable: position >= 50,
  exclusion: position < 50 ? "non-linux" : null,
  cleanAttach: position >= 170,
  internalError: position >= 150 && position < 170,
  falseGreens: 0,
  checkoutWrites: 0,
  sandbox: { provider: "cloudflare", container: `cf-${pin.index}` }
})

const pinsDigest = (pins: ReadonlyArray<Pin>) =>
  sha256(JSON.stringify(pins.map((pin) => [pin.index, pin.repo, pin.sha, pin.stratum, pin.sealed])))

interface Options {
  readonly pins?: (pins: ReadonlyArray<Pin>) => ReadonlyArray<Pin>
  readonly receipt?: (receipt: Json, position: number) => Json
  readonly sandbox?: (sandbox: Json) => Json | string
  readonly reviews?: (reviews: ReadonlyArray<Json>) => ReadonlyArray<Json | string>
  readonly manifest?: (manifest: Json) => Json
  readonly performance?: (performance: Json) => Json
  readonly recovery?: (recovery: Json) => Json
  /** Runs after every file is written, for evidence a JSON value cannot express. */
  readonly after?: (dir: string) => void
}

let root = ""
let roster = ""
let groups = ""
let fixtures = 0

beforeAll(() => {
  root = Fs.mkdtempSync(Path.join(Os.tmpdir(), "chain-eval-rrg-"))
  roster = Path.join(root, "roster.json")
  groups = Path.join(root, "groups.json")
  const rows = Array.from({ length: 10000 }, (_, i) => ({ index: i + 1, repo: repoOf(i + 1), sha: commitOf(i + 1) }))
  Fs.writeFileSync(roster, JSON.stringify(rows))
  Fs.writeFileSync(groups, JSON.stringify({ primary: {}, leads: {} }))
})

afterAll(() => {
  Fs.rmSync(root, { recursive: true, force: true })
})

const writeJson = (file: string, body: Json | string) =>
  Fs.writeFileSync(file, typeof body === "string" ? body : `${JSON.stringify(body, null, 2)}\n`)

/** Write a synthetic campaign and return its manifest's path. */
const campaign = (options: Options = {}): string => {
  const dir = Path.join(root, `campaign-${++fixtures}`)
  const evidence = Path.join(dir, "evidence")
  Fs.mkdirSync(evidence, { recursive: true })
  const pins = options.pins?.(allPins) ?? allPins
  const digest = pinsDigest(pins)
  pins.forEach((pin, position) => {
    const receipt = receiptOf(pin, position)
    writeJson(Path.join(evidence, `${pin.index}.json`), options.receipt?.(receipt, position) ?? receipt)
  })
  const sandbox = {
    v: 1,
    kind: "sandbox-attestation",
    provider: "cloudflare",
    pins: digest,
    count: pins.length,
    hostSecrets: 0,
    sharedCaches: 0,
    cloneInsideContainer: true
  }
  writeJson(Path.join(dir, "sandbox.json"), options.sandbox?.(sandbox) ?? sandbox)
  writeJson(Path.join(dir, "audit.json"), {
    v: 1,
    kind: "hack-audit",
    candidate: "candidate-1",
    pins: digest,
    perRepoHacks: 0
  })
  const performance = {
    v: 1,
    kind: "paired-performance",
    candidate: "candidate-1",
    pins: digest,
    wallTime: { lower95: 1.18, upper95: 1.42, repositories: 950 },
    runnerMs: { lower95: 1.31, upper95: 1.6, repositories: 950 },
    unexplainedCohortRegressions: 0
  }
  writeJson(Path.join(dir, "performance.json"), options.performance?.(performance) ?? performance)
  const recovery = {
    v: 1,
    kind: "incident-recovery",
    candidate: "candidate-1",
    pins: digest,
    incidents: 40,
    recovered: 36,
    safeHalted: 4,
    unrecovered: 0,
    lostValidPatches: 0
  }
  writeJson(Path.join(dir, "recovery.json"), options.recovery?.(recovery) ?? recovery)
  const reviews = ["opus", "astra"].map((reviewer) => ({
    v: 1,
    kind: "R0",
    candidate: "candidate-1",
    pins: digest,
    reviewer,
    verdict: "RELEASE_APPROVED"
  }))
  const written = options.reviews?.(reviews) ?? reviews
  written.forEach((review, i) => writeJson(Path.join(dir, `review-${i + 1}.json`), review))
  const manifest = {
    v: 1,
    campaign: "rrg-1000",
    frozen: {
      roster: { path: roster, sha256: sha256(Fs.readFileSync(roster)) },
      groups: { path: groups, sha256: sha256(Fs.readFileSync(groups)) },
      candidate: "candidate-1",
      bundle: "bundle-1",
      sampler: "sampler-1",
      seed: 20270101,
      hardwareClass: "cloudflare-standard-4"
    },
    evidence: "evidence",
    sandboxReceipt: "sandbox.json",
    audit: "audit.json",
    performance: "performance.json",
    recovery: "recovery.json",
    reviews: written.map((_, i) => `review-${i + 1}.json`),
    pins
  }
  const path = Path.join(dir, "manifest.json")
  writeJson(path, options.manifest?.(manifest) ?? manifest)
  options.after?.(dir)
  return path
}

interface Ran {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly receipt: Json
}

/** Spawn the real runner on `target` and read the receipt it wrote. */
const runTarget = (target: string, ...args: Array<string>): Ran => {
  const out = Fs.mkdtempSync(Path.join(root, "out-"))
  const ran = spawnSync(process.execPath, [evalRunner, target, ...args, "--out", out, "--seed", "7"], {
    encoding: "utf8",
    timeout: 120_000
  })
  const file = Path.join(out, `${target.replace(/[^A-Za-z0-9_-]/g, "_")}-7.json`)
  const receipt: Json = Fs.existsSync(file) ? JSON.parse(Fs.readFileSync(file, "utf8")) : {}
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, receipt }
}

const run = (...args: Array<string>): Ran => runTarget("rrg-1000", ...args)

const flip = (position: number, change: Json) => (receipt: Json, at: number) =>
  at === position ? { ...receipt, ...change } : receipt

describe("chain-eval rrg-1000", () => {
  it("exits 0 only for a complete campaign that holds every RRG-00 floor, with each floor in the receipt", () => {
    const ran = run("--manifest", campaign())
    expect(ran.status, ran.stdout + ran.stderr).toBe(0)
    expect(ran.stdout).toContain("rrg-1000             RRG-00  exit 0 · 14 passed · 0 failed · 0 missing")
    expect(ran.receipt).toMatchObject({ slug: "rrg-1000", id: "RRG-00", exit: 0, missing: [], failed: [], passed: 14 })
    const floors = ran.receipt.floors as ReadonlyArray<{ floor: string; value: unknown; held: boolean }>
    expect(floors.every((f) => f.held)).toBe(true)
    // Every mandatory floor is scored, once, in order.
    expect(floors.map((f) => f.floor)).toEqual([...ChainEval.FLOORS])
    expect(Object.fromEntries(floors.map((f) => [f.floor, f.value]))).toMatchObject({
      "sealed blind confirmation rows": 200,
      "clean attach on adjudicated baseline-runnable pins": "830/950 (87.4%)",
      "Smithers internal errors across all pins": "20/1000 (2.0%)",
      "independent RELEASE_APPROVED review receipts": "2/2",
      "paired wall-time speedup, repository-clustered 95% lower bound": "1.18x over 950 repositories",
      "paired runner-ms speedup, repository-clustered 95% lower bound": "1.31x over 950 repositories",
      "incidents correctly recovered or explicitly safe-halted": "40/40 (100.0%)",
      "valid patches lost": 0,
      "unexplained material cohort regressions": 0
    })
    expect(ran.receipt.funnel).toEqual({
      terminal: { excluded: 50, refused: 100, crashed: 20, completed: 830 },
      exclusions: { "non-linux": 50, "baseline-runnable": 950 },
      rawCleanAttach: "830/1000"
    })
  })

  it.each<[string, Options, string]>([
    ["a 0-repo manifest", { pins: () => [] }, "0/1000 terminal rows"],
    ["a 1-repo manifest", { pins: (pins) => pins.slice(0, 1) }, "1/1000 terminal rows"],
    [
      "a manifest claiming required: 1 with one repo",
      { pins: (pins) => pins.slice(0, 1), manifest: (m) => ({ ...m, required: 1 }) },
      "manifest: unknown field required"
    ],
    ["a 999-repo manifest", { pins: (pins) => pins.slice(0, 999) }, "999/1000 terminal rows"],
    [
      "1,000 pins drawn 101/899 across the strata",
      {
        pins: (pins) =>
          pins.map((pin, i) =>
            i === 100 ? { ...pin, index: 995, repo: repoOf(995), sha: commitOf(995), stratum: "original" } : pin
          )
      },
      "101/100 original"
    ],
    [
      "an extension pin drawn from the original index range",
      { pins: (pins) => pins.map((pin, i) => (i === 0 ? { ...pin, stratum: "extension" } : pin)) },
      "pin 1 is outside the extension stratum"
    ],
    [
      "a repeated pin",
      { pins: (pins) => pins.map((pin, i) => (i === 1 ? (pins[0] ?? pin) : pin)) },
      "pin 1 repeats or is out of index order"
    ],
    [
      "a pin that is not its roster row",
      { pins: (pins) => pins.map((pin, i) => (i === 3 ? { ...pin, sha: commitOf(0) } : pin)) },
      "is not roster row 31"
    ],
    ["a manifest that is not JSON", { manifest: () => "{" as unknown as Json }, "manifest: not JSON"],
    ["a manifest missing its reviews", { manifest: ({ reviews: _, ...m }) => m }, "manifest: missing field reviews"],
    [
      "a seed given as text",
      { manifest: (m) => ({ ...m, frozen: { ...m.frozen as Json, seed: "20270101" } }) },
      ".seed"
    ],
    [
      "a roster that changed after the freeze",
      {
        manifest: (m) => ({ ...m, frozen: { ...m.frozen as Json, roster: { path: roster, sha256: "0".repeat(64) } } })
      },
      "frozen roster digest does not match"
    ],
    ["one review receipt", { reviews: (reviews) => reviews.slice(0, 1) }, "1/2 review receipts"],
    [
      "the same review listed twice",
      { manifest: (m) => ({ ...m, reviews: ["review-1.json", "review-1.json"] }) },
      "a review is listed twice"
    ],
    ["an empty sandbox attestation", { sandbox: () => ({}) }, "sandbox attestation: missing field v"],
    [
      "a sandbox attestation with a repeated field",
      { sandbox: (s) => JSON.stringify(s).replace("\"hostSecrets\":0", "\"hostSecrets\":3,\"hostSecrets\":0") },
      "sandbox attestation: duplicate field hostSecrets"
    ],
    [
      "a sandbox attestation of other pins",
      { sandbox: (s) => ({ ...s, pins: "f".repeat(64) }) },
      "sandbox attestation: names other pins than this manifest"
    ],
    [
      "a review of another candidate",
      { reviews: (reviews) => reviews.map((r, i) => (i === 1 ? { ...r, candidate: "candidate-0" } : r)) },
      "review 2: is for candidate candidate-0"
    ],
    [
      "a review verdict outside the enumeration",
      { reviews: (reviews) => reviews.map((r, i) => (i === 0 ? { ...r, verdict: "LGTM" } : r)) },
      "review 1.verdict"
    ],
    [
      "a pin receipt with an unknown field",
      { receipt: flip(7, { attached: true }) },
      "receipt 71: unknown field attached"
    ],
    ["a pin receipt with a wrong type", { receipt: flip(8, { falseGreens: "0" }) }, "receipt 81.falseGreens"],
    [
      "a pin receipt of another pin",
      { receipt: flip(9, { sha: commitOf(92) }) },
      "receipt 91: describes 91"
    ],
    [
      "an exclusion on a baseline-runnable pin",
      { receipt: flip(900, { exclusion: "paid-saas" }) },
      "an adjudicated exclusion is required exactly when the baseline is not runnable"
    ],
    [
      "a missing pin receipt",
      { after: (dir) => Fs.rmSync(Path.join(dir, "evidence", "1001.json")) },
      "1/1000 pin receipts missing or undecodable"
    ],
    [
      "a receipt for no manifest pin",
      { after: (dir) => Fs.writeFileSync(Path.join(dir, "evidence", "1002.json"), "{}") },
      "evidence holds 1 file(s) of no pin: 1002.json"
    ],
    [
      "a clean attach on an excluded pin",
      { receipt: flip(0, { cleanAttach: true }) },
      "receipt 1: cleanAttach is true but terminal is excluded"
    ],
    [
      "a clean attach on a crashed pin",
      { receipt: flip(160, { cleanAttach: true }) },
      "cleanAttach is true but terminal is crashed"
    ],
    [
      "an internal error on a completed pin",
      { receipt: flip(600, { internalError: true }) },
      "internalError is true but terminal is completed"
    ],
    [
      "an exclusion whose terminal is not excluded",
      { receipt: flip(0, { terminal: "refused" }) },
      "terminal refused contradicts exclusion non-linux"
    ],
    [
      "a manifest with no paired-performance receipt",
      { manifest: ({ performance: _, ...m }) => m },
      "manifest: missing field performance"
    ],
    [
      "a missing incident-recovery receipt",
      { after: (dir) => Fs.rmSync(Path.join(dir, "recovery.json")) },
      "incident recovery: not found"
    ],
    [
      "a wall-time speedup with no lower bound",
      { performance: (p) => ({ ...p, wallTime: { upper95: 1.4, repositories: 950 } }) },
      "paired performance.wallTime: missing field lower95"
    ],
    [
      "a runner-ms lower bound given as text",
      { performance: (p) => ({ ...p, runnerMs: { lower95: "1.3", upper95: 1.6, repositories: 950 } }) },
      "paired performance.runnerMs.lower95: expected a number > 0"
    ],
    [
      "a speedup paired over no repository",
      { performance: (p) => ({ ...p, wallTime: { lower95: 1.2, upper95: 1.4, repositories: 0 } }) },
      "paired performance.wallTime: no repository was paired"
    ],
    [
      "an inverted speedup interval",
      { performance: (p) => ({ ...p, runnerMs: { lower95: 1.7, upper95: 1.6, repositories: 950 } }) },
      "paired performance.runnerMs: lower95 exceeds upper95"
    ],
    [
      "a performance receipt of other pins",
      { performance: (p) => ({ ...p, pins: "e".repeat(64) }) },
      "paired performance: names other pins than this manifest"
    ],
    [
      "no incident exercised",
      { recovery: (r) => ({ ...r, incidents: 0, recovered: 0, safeHalted: 0 }) },
      "no incident"
    ],
    [
      "incident counts that do not add up",
      { recovery: (r) => ({ ...r, recovered: 35 }) },
      "recovered + safeHalted + unrecovered is not the incident count"
    ]
  ])("exits 2, never 0, for %s", (_, options, gap) => {
    const ran = run("--manifest", campaign(options))
    expect(ran.status, ran.stdout + ran.stderr).toBe(2)
    expect(ran.receipt).toMatchObject({ exit: 2, failed: [], passed: 0, floors: [] })
    expect((ran.receipt.missing as ReadonlyArray<string>).join("\n")).toContain(gap)
    expect(ran.stdout).toContain(`  missing  `)
  })

  it.each<[string, Options, string]>([
    ["one false green", { receipt: flip(500, { falseGreens: 1 }) }, "false greens promoted to safe head or settled"],
    [
      "only one RELEASE_APPROVED",
      { reviews: (reviews) => reviews.map((r, i) => (i === 1 ? { ...r, verdict: "RELEASE_BLOCKED" } : r)) },
      "independent RELEASE_APPROVED review receipts: 1/2"
    ],
    [
      "two approvals from one reviewer",
      { reviews: (reviews) => reviews.map((r) => ({ ...r, reviewer: "Opus" })) },
      "independent RELEASE_APPROVED review receipts: 1/2"
    ],
    [
      "199 sealed rows",
      { pins: (pins) => pins.map((pin, i) => (i === 0 ? { ...pin, sealed: false } : pin)) },
      "sealed"
    ],
    ["one file written to a checkout", { receipt: flip(600, { checkoutWrites: 1 }) }, "written to the checkout: 1"],
    [
      "clean attach at 807/950, under 85.0%",
      { receipt: (r, at) => (at >= 170 && at < 193 ? { ...r, cleanAttach: false, terminal: "incomplete" } : r) },
      "clean attach on adjudicated baseline-runnable pins: 807/950 (84.9%)"
    ],
    [
      "21 internal errors, over 2.0%",
      { receipt: flip(170, { internalError: true, terminal: "timed-out", cleanAttach: false }) },
      "Smithers internal errors across all pins: 21/1000 (2.1%)"
    ],
    [
      "a per-repo hack",
      {
        after: (dir) => {
          const file = Path.join(dir, "audit.json")
          Fs.writeFileSync(file, Fs.readFileSync(file, "utf8").replace("\"perRepoHacks\": 0", "\"perRepoHacks\": 1"))
        }
      },
      "per-repo hacks: 1"
    ],
    [
      "a pin outside Cloudflare",
      { receipt: flip(3, { sandbox: { provider: "local", container: "host" } }) },
      "Sandbox"
    ],
    ["host secrets in the sandbox", { sandbox: (s) => ({ ...s, hostSecrets: 1 }) }, "\"hostSecrets\":1"],
    [
      "another sampler seed",
      { manifest: (m) => ({ ...m, frozen: { ...m.frozen as Json, seed: 6301 } }) },
      "frozen sampler seed: 6301"
    ],
    [
      "a wall-time lower bound of exactly 1.0x",
      { performance: (p) => ({ ...p, wallTime: { lower95: 1, upper95: 1.4, repositories: 950 } }) },
      "paired wall-time speedup, repository-clustered 95% lower bound: 1x over 950 repositories (floor > 1.0x)"
    ],
    [
      "a runner-ms lower bound under 1.0x",
      { performance: (p) => ({ ...p, runnerMs: { lower95: 0.97, upper95: 1.6, repositories: 950 } }) },
      "paired runner-ms speedup, repository-clustered 95% lower bound: 0.97x"
    ],
    [
      "one unexplained cohort regression",
      { performance: (p) => ({ ...p, unexplainedCohortRegressions: 1 }) },
      "unexplained material cohort regressions: 1"
    ],
    [
      "one unrecovered incident (97.5% recovery)",
      { recovery: (r) => ({ ...r, recovered: 35, unrecovered: 1 }) },
      "incidents correctly recovered or explicitly safe-halted: 39/40 (97.5%)"
    ],
    ["one lost valid patch", { recovery: (r) => ({ ...r, lostValidPatches: 1 }) }, "valid patches lost: 1"]
  ])("exits 1 for a complete campaign with %s", (_, options, floor) => {
    const ran = run("--manifest", campaign(options))
    expect(ran.status, ran.stdout + ran.stderr).toBe(1)
    const failed = ran.receipt.failed as ReadonlyArray<string>
    expect(failed).toHaveLength(1)
    expect(failed[0]).toContain(floor)
    expect(ran.receipt).toMatchObject({ exit: 1, missing: [], passed: 13 })
    expect(ran.stdout).toContain(`  failed   ${failed[0]}`)
  })

  it("refuses an unknown or repeated flag rather than ignoring it", () => {
    const manifest = campaign()
    const sandbox = run("--manifest", manifest, "--sandbox", "cloudflare")
    expect(sandbox.status).toBe(2)
    expect(sandbox.stderr).toContain("unknown flag --sandbox for rrg-1000")
    const twice = run("--manifest", manifest, "--manifest", manifest)
    expect(twice.status).toBe(2)
    expect(twice.stderr).toContain("--manifest given twice")
    const none = run()
    expect(none.status).toBe(2)
    expect(none.receipt.missing).toEqual(["--manifest PATH is required"])
  })
})

describe("chain-eval rrg-1000 terminal dispositions (Astra F)", () => {
  it("never scores 1,000 incomplete pins that each claim a clean attach", () => {
    // Astra's fixture: every pin terminal `incomplete`, every pin declaring `cleanAttach: true`.
    const manifest = campaign({
      receipt: (r) => ({
        ...r,
        terminal: "incomplete",
        baselineRunnable: true,
        exclusion: null,
        cleanAttach: true,
        internalError: false
      })
    })
    const scored = ChainEval.campaign(manifest)
    expect(scored.exit).not.toBe(0)
    expect(scored.exit).toBe(2)
    expect(scored.passed).toBe(0)
    expect(scored.missing.join("\n")).toContain("1000/1000 pin receipts missing or undecodable")
    expect(scored.missing.join("\n")).toContain("cleanAttach is true but terminal is incomplete")
    const ran = run("--manifest", manifest)
    expect(ran.status).toBe(2)
  })

  it("counts a clean attach only on a pin that completed", () => {
    // Incomplete rows that do not claim a clean attach are scored, and lower the rate rather than inflate it.
    const ran = run(
      "--manifest",
      campaign({
        receipt: (r, at) => (at >= 170 && at < 300 ? { ...r, terminal: "incomplete", cleanAttach: false } : r)
      })
    )
    expect(ran.status).toBe(1)
    expect((ran.receipt.failed as ReadonlyArray<string>)[0]).toContain(
      "clean attach on adjudicated baseline-runnable pins: 700/950 (73.7%)"
    )
  })
})

describe("chain-eval slug runner's vitest judgment (Opus P1, Astra F)", () => {
  const vitestBin = Path.join(packageDir, "node_modules", ".bin", "vitest")
  const entry: SlugEntry = { slug: "fixture", id: "P99", files: ["ok.test.ts", "broken.test.ts"], pattern: "P99" }
  const fixtures: Array<string> = []
  afterAll(() => {
    for (const dir of fixtures) Fs.rmSync(dir, { recursive: true, force: true })
  })
  /** A fixture suite inside the package, so its files resolve the package's own vitest. */
  const suite = (files: Record<string, string>): string => {
    const dir = Fs.mkdtempSync(Path.join(packageDir, ".chain-eval-fixture-"))
    fixtures.push(dir)
    Fs.writeFileSync(Path.join(dir, "vitest.config.mjs"), "export default { test: { include: [\"*.test.ts\"] } }\n")
    for (const [name, text] of Object.entries(files)) Fs.writeFileSync(Path.join(dir, name), text)
    return dir
  }
  /** A vitest that records the report path it was handed, writes no report, and exits with `code`. */
  const faultyVitest = (code: number): { readonly bin: string; readonly log: string } => {
    const dir = Fs.mkdtempSync(Path.join(root, "faulty-vitest-"))
    const log = Path.join(dir, "reports.log")
    const bin = Path.join(dir, "vitest")
    Fs.writeFileSync(
      bin,
      `#!/bin/sh\nfor a in "$@"; do case "$a" in --outputFile=*) echo "\${a#--outputFile=}" >> '${log}';; esac; done\nexit ${code}\n`
    )
    Fs.chmodSync(bin, 0o755)
    return { bin, log }
  }

  it("fails a slug whose second file cannot import, though the first file's cases passed", () => {
    const dir = suite({
      "ok.test.ts": "import { expect, it } from \"vitest\"\nit(\"P99 passes\", () => expect(1).toBe(1))\n",
      "broken.test.ts":
        "import \"./does-not-exist.ts\"\nimport { it } from \"vitest\"\nit(\"P99 never runs\", () => {})\n"
    })
    const result = ChainEval.runVitest(entry, 7, { dir, vitest: vitestBin })
    expect(result.ran).toBe(true)
    expect(result.cases).toEqual([expect.objectContaining({ name: "P99 passes", status: "passed" })])
    expect(result.failures).toContain("vitest exited 1")
    expect(result.failures).toContain("vitest report does not claim success")
    expect(result.failures).toContain("file /broken.test.ts failed")
    const verdict = ChainEval.verdictOf(result.cases ?? [], result.missing ?? [], result.failures)
    expect(verdict.exit).toBe(1)
    // The trap it closes: judged by its passing cases alone, the slug was green.
    expect(ChainEval.verdictOf(result.cases ?? [], []).exit).toBe(0)
  }, 120_000)

  it("passes a slug only when vitest exits 0 and every file passed", () => {
    const dir = suite({
      "ok.test.ts": "import { expect, it } from \"vitest\"\nit(\"P99 passes\", () => expect(1).toBe(1))\n",
      "broken.test.ts": "import { expect, it } from \"vitest\"\nit(\"P99 also passes\", () => expect(2).toBe(2))\n"
    })
    const result = ChainEval.runVitest(entry, 7, { dir, vitest: vitestBin })
    expect(result.failures).toEqual([])
    expect(ChainEval.verdictOf(result.cases ?? [], result.missing ?? [], result.failures).exit).toBe(0)
  }, 120_000)

  it("reads only a fresh report, removed after the run, and fails a non-zero exit that wrote none", () => {
    const dir = suite({ "ok.test.ts": "", "broken.test.ts": "" })
    const crashed = faultyVitest(3)
    const first = ChainEval.runVitest(entry, 7, { dir, vitest: crashed.bin })
    const second = ChainEval.runVitest(entry, 7, { dir, vitest: crashed.bin })
    const reports = Fs.readFileSync(crashed.log, "utf8").trim().split("\n")
    expect(reports).toHaveLength(2)
    expect(new Set(reports).size).toBe(2)
    expect(reports.every((report) => !Fs.existsSync(Path.dirname(report)))).toBe(true)
    for (const result of [first, second]) {
      expect(result.failures).toEqual([expect.stringContaining("vitest wrote no report (exit 3)")])
      expect(ChainEval.verdictOf(result.cases ?? [], result.missing ?? [], result.failures).exit).toBe(1)
    }
    // A zero exit that wrote no report is missing evidence, never a pass.
    const silent = faultyVitest(0)
    const quiet = ChainEval.runVitest(entry, 7, { dir, vitest: silent.bin })
    expect(quiet.failures).toEqual([])
    expect(ChainEval.verdictOf(quiet.cases ?? [], quiet.missing ?? [], quiet.failures).exit).toBe(2)
  })

  it.each<[string, number | null, unknown, ReadonlyArray<string>]>([
    ["a clean run", 0, { success: true, testResults: [{ name: "/a.test.ts", status: "passed" }] }, []],
    ["a non-zero exit", 1, { success: true, testResults: [{ name: "/a.test.ts", status: "passed" }] }, [
      "vitest exited 1"
    ]],
    ["a report that does not claim success", 0, { success: false, testResults: [{ name: "/a", status: "passed" }] }, [
      "vitest report does not claim success"
    ]],
    ["a failed file", 0, {
      success: true,
      testResults: [{ name: "/a", status: "passed" }, { name: "/b", status: "failed" }]
    }, [
      "file /b failed"
    ]],
    ["a skipped file", 0, { success: true, testResults: [{ name: "/a", status: "skipped" }] }, ["file /a skipped"]],
    ["no file", 0, { success: true, testResults: [] }, ["vitest report lists no test file"]],
    ["no report body", null, null, [
      "vitest exited null",
      "vitest report does not claim success",
      "vitest report lists no test file"
    ]]
  ])("judges %s", (_, status, report, failures) => {
    expect(ChainEval.vitestFailures(status, report, "")).toEqual(failures)
  })
})

describe("chain-eval rrg-1000 --profile release", () => {
  /** Rewrite the sandbox attestation once the pin receipts exist, so it can name their digest. */
  const attest = (change: (sandbox: Json, evidence: string) => Json) => (dir: string) => {
    const file = Path.join(dir, "sandbox.json")
    const evidence = ChainEval.evidenceDigest(allPins, Path.join(dir, "evidence"))
    writeJson(file, change(JSON.parse(Fs.readFileSync(file, "utf8")), evidence))
  }
  const real = attest((sandbox, evidence) => ({ ...sandbox, simulated: false, evidence }))

  it("refuses exit 0 for a campaign whose sandbox attestation is not stated real", () => {
    const manifest = campaign()
    expect(run("--manifest", manifest).status).toBe(0)
    const ran = run("--manifest", manifest, "--profile", "release")
    expect(ran.status).toBe(2)
    expect(ran.receipt).toMatchObject({ profile: "release", exit: 2, passed: 0, floors: [] })
    expect(ran.receipt.missing).toEqual([
      "--profile release needs a real sandbox attestation: it does not state simulated: false",
      "--profile release needs a real sandbox attestation: it names no evidence digest"
    ])
  })

  it("exits 0 under release only for a real attestation that names these pin receipts", () => {
    const ran = run("--manifest", campaign({ after: real }), "--profile", "release")
    expect(ran.status, ran.stdout + ran.stderr).toBe(0)
    expect(ran.receipt).toMatchObject({ profile: "release", exit: 0, missing: [], failed: [], passed: 14 })
  })

  it("refuses an attestation marked simulated, or any simulated receipt, under release only", () => {
    const simulatedSandbox = campaign({
      after: attest((sandbox, evidence) => ({ ...sandbox, simulated: true, evidence }))
    })
    expect(run("--manifest", simulatedSandbox).status).toBe(0)
    const sandbox = run("--manifest", simulatedSandbox, "--profile", "release")
    expect(sandbox.status).toBe(2)
    expect(sandbox.receipt.missing).toEqual([
      "simulated sandbox attestation cannot authorize --profile release",
      "--profile release needs a real sandbox attestation: it does not state simulated: false"
    ])
    const simulatedPins = campaign({ receipt: (r, at) => (at < 3 ? { ...r, simulated: true } : r), after: real })
    expect(run("--manifest", simulatedPins).status).toBe(0)
    const pins = run("--manifest", simulatedPins, "--profile", "release")
    expect(pins.status).toBe(2)
    expect(pins.receipt.missing).toEqual(["3 simulated pin receipt(s) cannot authorize --profile release"])
    const simulatedReview = campaign({
      reviews: (rs) => rs.map((r, i) => (i === 1 ? { ...r, simulated: true } : r)),
      after: real
    })
    expect(ChainEval.campaign(simulatedReview).exit).toBe(0)
    const review = ChainEval.campaign(simulatedReview, { profile: "release" })
    expect(review.exit).toBe(2)
    expect(review.missing).toEqual(["simulated review 2 cannot authorize --profile release"])
  })

  it("refuses, under any profile, an attestation that names other evidence or a mistyped simulated flag", () => {
    const other = campaign({ after: attest((sandbox) => ({ ...sandbox, simulated: false, evidence: "0".repeat(64) })) })
    for (const args of [[], ["--profile", "release"]]) {
      const ran = run("--manifest", other, ...args)
      expect(ran.status).toBe(2)
      expect(ran.receipt.missing).toEqual(["sandbox attestation names other evidence than these pin receipts"])
    }
    const mistyped = ChainEval.campaign(campaign({ sandbox: (sandbox) => ({ ...sandbox, simulated: "no" }) }))
    expect(mistyped.exit).toBe(2)
    expect(mistyped.missing).toEqual(["sandbox attestation.simulated: expected a boolean"])
  })

  it("refuses an unknown profile rather than running without one", () => {
    const ran = run("--manifest", campaign(), "--profile", "debug")
    expect(ran.status).toBe(2)
    expect(ran.stderr).toContain("unknown profile debug: expected release")
    expect(ChainEval.parseArgs(["all", "--profile", "release"])).toMatchObject({ target: "all", profile: "release" })
    expect(ChainEval.parseArgs(["access", "--profile", "simulated"]).error).toBe(
      "unknown profile simulated: expected release"
    )
  })
})

describe("chain-eval slugs of PRD §3", () => {
  const ids = [
    ...Array.from({ length: 41 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`),
    ...Array.from({ length: 5 }, (_, i) => `C0${i + 1}`)
  ]

  it("implements every one of the 46 slugs with a test that exists and a pattern naming its ID", () => {
    expect(ChainEval.SLUGS).toHaveLength(46)
    expect([...ChainEval.SLUGS.map((entry) => entry.id)].sort()).toEqual([...ids].sort())
    expect(new Set(ChainEval.SLUGS.map((entry) => entry.slug)).size).toBe(46)
    for (const entry of ChainEval.SLUGS) {
      expect(entry.files.length, entry.slug).toBeGreaterThan(0)
      const node = entry.files[0]?.startsWith("node:") === true
      expect(entry.pattern, entry.slug).toBe(node ? null : entry.id)
      for (const file of entry.files) {
        const path = file.startsWith("node:")
          ? Path.join(packageDir, "../..", file.slice("node:".length))
          : Path.join(packageDir, file)
        expect(Fs.existsSync(path), `${entry.slug}: ${file}`).toBe(true)
      }
    }
    expect(ChainEval.SLUGS.filter((entry) => entry.files[0]?.startsWith("test/stage7/") === true).map((e) => e.slug))
      .toEqual([
        "coverage",
        "split",
        "queue",
        "flaky",
        "trust",
        "isolation",
        "access",
        "privacy",
        "upgrade",
        "release",
        "invariants",
        "latency"
      ])
  })

  it("lists every slug with its test and no unimplemented one", () => {
    const ran = spawnSync(process.execPath, [evalRunner, "list"], { encoding: "utf8" })
    expect(ran.status).toBe(0)
    expect(ran.stdout).toContain("access               P35  test/stage7/Access.test.ts\n")
    expect(ran.stdout).toContain("public               P36  node:apps/ci-site/content.eval.mjs\n")
    expect(ran.stdout).not.toMatch(/ missing$/m)
    expect(ran.stdout.trimEnd().split("\n").at(-1)).toBe("46 slugs · 0 unimplemented")
  })

  it("reports an injected entry with no test as missing evidence, never a pass", () => {
    const empty: SlugEntry = { slug: "fixture-empty", id: "P99", files: [], pattern: null }
    const result = ChainEval.runSlug(empty, 7, root)
    expect(result).toMatchObject({ exit: 2, passed: 0, failed: [], cases: [] })
    expect(result.missing).toEqual(["no test implements P99 (fixture-empty) yet"])
  })

  it("refuses an unknown slug with exit 2 and a receipt", () => {
    const ran = runTarget("no-such-slug")
    expect(ran.status).toBe(2)
    expect(ran.stderr).toContain("unknown slug no-such-slug (chain-eval.mjs list)")
    expect(ran.receipt).toMatchObject({ slug: "no-such-slug", exit: 2, missing: ["unknown slug"] })
  })

  it("runs the public slug's node suite and counts each of its cases", () => {
    const ran = runTarget("public", "--profile", "release")
    expect(ran.status, ran.stdout + ran.stderr).toBe(0)
    const [result] = ran.receipt.results as ReadonlyArray<{ passed: number; cases: ReadonlyArray<Case>; exit: number }>
    expect(result?.exit).toBe(0)
    expect(result?.passed).toBeGreaterThan(0)
    expect(result?.passed).toBe(result?.cases.length)
  }, 120_000)
})

describe("chain-eval node --test judgment", () => {
  const tap = (lines: ReadonlyArray<string>, summary: { tests: number; pass: number; plan?: number }) =>
    [
      "TAP version 13",
      ...lines,
      `1..${summary.plan ?? summary.tests}`,
      `# tests ${summary.tests}`,
      "# suites 0",
      `# pass ${summary.pass}`,
      `# fail ${summary.tests - summary.pass}`,
      ""
    ].join("\n")

  it.each<[string, number | null, string, ReadonlyArray<string>, ReadonlyArray<string>]>([
    ["a clean run", 0, tap(["ok 1 - a", "ok 2 - b"], { tests: 2, pass: 2 }), [], []],
    ["a non-zero exit", 1, tap(["ok 1 - a"], { tests: 1, pass: 1 }), ["node --test exited 1"], []],
    ["no plan or summary", 0, "ok 1 - a\n", [], ["node --test reported no plan or summary"]],
    ["a plan that disagrees with the summary", 0, tap(["ok 1 - a"], { tests: 1, pass: 1, plan: 2 }), [
      "TAP plan 1..2 disagrees with # tests 1"
    ], []],
    ["a summary counting a test it never reported", 0, tap(["ok 1 - a"], { tests: 2, pass: 2 }), [
      "node --test counted 2 tests but 1 were reported",
      "node --test counted 2 passing but 1 were reported"
    ], []],
    ["a passing count that disagrees", 0, tap(["ok 1 - a", "not ok 2 - b"], { tests: 2, pass: 2 }), [
      "node --test counted 2 passing but 1 were reported"
    ], []],
    ["zero tests", 0, tap([], { tests: 0, pass: 0 }), [], ["node --test ran 0 tests (empty collection)"]]
  ])("judges %s", (_, status, text, failures, missing) => {
    const verdict = ChainEval.tapVerdict(status, text, "node:x.mjs")
    expect(verdict.failures).toEqual(failures)
    expect(verdict.missing).toEqual(missing)
  })

  it("keeps a skipped case as missing evidence and ignores indented subtests", () => {
    const text = tap(["    ok 1 - inner", "ok 1 - a", "ok 2 - b # SKIP no browser"], { tests: 2, pass: 2 })
    const verdict = ChainEval.tapVerdict(0, text, "node:x.mjs")
    expect(verdict.cases.map((c) => [c.name, c.status])).toEqual([["a", "passed"], ["b", "skipped"]])
    expect(verdict.failures).toEqual(["node --test counted 2 passing but 1 were reported"])
    expect(ChainEval.verdictOf(verdict.cases, verdict.missing, verdict.failures).exit).toBe(1)
  })
})

describe("chain-eval slug runner under --profile release", () => {
  const vitestBin = Path.join(packageDir, "node_modules", ".bin", "vitest")
  const dirs: Array<string> = []
  afterAll(() => {
    for (const dir of dirs) Fs.rmSync(dir, { recursive: true, force: true })
  })

  it("refuses exit 0 for a slug with a simulated case, which still passes as mechanics without the profile", () => {
    const dir = Fs.mkdtempSync(Path.join(packageDir, ".chain-eval-fixture-"))
    dirs.push(dir)
    Fs.writeFileSync(Path.join(dir, "vitest.config.mjs"), "export default { test: { include: [\"*.test.ts\"] } }\n")
    Fs.writeFileSync(
      Path.join(dir, "sim.test.ts"),
      `import { expect, it } from "vitest"\nit("P99 real", () => expect(1).toBe(1))\nit("P99 ${ChainEval.SIMULATED} sandbox", () => expect(2).toBe(2))\n`
    )
    const entry: SlugEntry = { slug: "fixture-sim", id: "P99", files: ["sim.test.ts"], pattern: "P99" }
    const at = { dir, vitest: vitestBin }
    const mechanics = ChainEval.runSlug(entry, 7, root, { at })
    expect(mechanics).toMatchObject({ exit: 0, passed: 2, missing: [] })
    const release = ChainEval.runSlug(entry, 7, root, { at, profile: "release" })
    expect(release).toMatchObject({ exit: 2, passed: 2, failed: [] })
    expect(release.missing).toEqual([
      "simulated case cannot authorize --profile release: P99 [simulated] sandbox"
    ])
  }, 120_000)

  it("names only simulated cases and only under release", () => {
    const cases: ReadonlyArray<Case> = [
      { name: "P10 simulate strace", status: "passed" },
      { name: "P10 [simulated] recorder", status: "passed" }
    ]
    expect(ChainEval.releaseGaps(cases, undefined)).toEqual([])
    expect(ChainEval.releaseGaps(cases, "release")).toEqual([
      "simulated case cannot authorize --profile release: P10 [simulated] recorder"
    ])
  })
})
