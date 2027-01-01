import { digestSync } from "@smthrs/crypto/Sha256"
import * as Effect from "effect/Effect"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, posix, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import * as Chain from "../../src/chain/index.ts"
import {
  canonicalDigest,
  canonicalJson,
  compareText,
  derive,
  Generation,
  isStrict,
  logit,
  populationStabilityIndex,
  reduce,
  resume,
  riskDensityOf,
  scoreHistogram,
  sha256Bytes,
  sha256Text,
  sigmoid,
  sortedUnique,
  stateDigest,
  toPpm,
  wilsonLower95
} from "../../src/chain/index.ts"
import * as Ports from "../../src/ports/index.ts"
import * as Cutoffs from "../../src/predictive/Cutoffs.ts"
import * as Drift from "../../src/predictive/Drift.ts"
import * as Prior from "../../src/predictive/Prior.ts"
import * as Rules from "../../src/predictive/Rules.ts"
import { commitAt, fold, history, line, simpleWorld } from "./harness.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const tsc = createRequire(import.meta.url).resolve("typescript/lib/tsc.js")

const walk = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
  )

const load = (dir: string, prefix: string, pattern: RegExp): Map<string, string> =>
  new Map(
    walk(dir).filter((file) => pattern.test(file)).map((file) => [
      posix.join(prefix, relative(dir, file).split("\\").join("/")),
      readFileSync(file, "utf8")
    ])
  )

// Layer 2 vocabulary and host access that must never appear inside `chain/`.
const LAYER2 =
  /ultra[-_ ]?fast|skip_?unrun|skip_?tag|budget|quota|confidence|cold_?hours|github|preference|settlement|knob|entitlement/i
const HOST =
  /\bDate\b|performance\.|Math\.random|\bprocess\b|globalThis|\bconsole\b|setTimeout|setInterval|require\(|\bfetch\(|node:|\bimport\s*\(/
const SPECIFIERS = /(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']/g

/** Every violation of the Layer 1 boundary in a set of files keyed by their path under one root. */
const audit = (files: ReadonlyMap<string, string>, scope: string): ReadonlyArray<string> => {
  const violations: Array<string> = []
  for (const [path, text] of files) {
    const layer2 = LAYER2.exec(text)
    if (layer2 !== null) violations.push(`${path}: layer 2 token ${layer2[0]}`)
    const host = HOST.exec(text)
    if (host !== null) violations.push(`${path}: host access ${host[0]}`)
    for (const match of text.matchAll(SPECIFIERS)) {
      const specifier = match[1] ?? match[2]!
      if (specifier.startsWith(".")) {
        const target = posix.normalize(posix.join(posix.dirname(path), specifier))
        const emitted = [target, target.replace(/\.[jt]s$/, ".d.ts")]
        if (!target.startsWith(`${scope}/`) || !emitted.some((file) => files.has(file))) {
          violations.push(`${path}: edge to ${target}`)
        }
      } else if (specifier !== "effect" && !specifier.startsWith("effect/")) {
        violations.push(`${path}: import ${specifier}`)
      }
    }
  }
  return violations
}

const sources = () => load(join(root, "src/chain"), "src/chain", /\.ts$/)

describe("P07 boundary: compile-time", () => {
  it("compiles src/chain and src/ports with no Node or DOM types", () => {
    const config = JSON.parse(readFileSync(join(root, "tsconfig.chain.json"), "utf8"))
    expect(config.compilerOptions.types).toEqual([])
    expect(config.compilerOptions.lib).toEqual(["ES2024"])
    expect(() => execFileSync(process.execPath, [tsc, "-p", "tsconfig.chain.json"], { cwd: root, stdio: "pipe" }))
      .not.toThrow()
  })

  it("emits JavaScript and declarations with no edge outside chain", () => {
    const out = mkdtempSync(join(tmpdir(), "chain-emit-"))
    try {
      execFileSync(process.execPath, [
        tsc,
        "-p",
        "tsconfig.chain.json",
        "--noEmit",
        "false",
        "--declaration",
        "--outDir",
        out
      ], {
        cwd: root,
        stdio: "pipe"
      })
      const emitted = load(join(out, "chain"), "chain", /\.(js|d\.ts)$/)
      expect(emitted.size).toBe(2 * sources().size)
      expect(audit(emitted, "chain")).toEqual([])
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

describe("P07 boundary: source audit and negative controls", () => {
  it("finds zero outward edges, Layer 2 tokens or host access in chain", () => {
    const files = sources()
    for (
      const module of [
        "Model",
        "Math",
        "Commit",
        "Obligations",
        "Graph",
        "Derive",
        "Evidence",
        "Classifier",
        "CacheTriage",
        "Proof",
        "Heads",
        "Reconcile",
        "index"
      ]
    ) expect(files.has(`src/chain/${module}.ts`)).toBe(true)
    expect(audit(files, "src/chain")).toEqual([])
  })

  it("catches mutant 1: importing predictive/Rules.ts defaultEconomics", () => {
    const files = sources()
    files.set(
      "src/chain/Model.ts",
      `import { defaultEconomics } from "../predictive/Rules.ts"\n${files.get("src/chain/Model.ts")!}`
    )
    expect(audit(files, "src/chain")).toEqual([
      "src/chain/Model.ts: edge to src/predictive/Rules.ts"
    ])
  })

  it("catches mutant 2: a hidden ultraFast flag in the model", () => {
    const files = sources()
    const text = files.get("src/chain/ModelCore.ts")!
    files.set(
      "src/chain/ModelCore.ts",
      text.replace("  diff: Schema.NullOr(Digest),", "  diff: Schema.NullOr(Digest),\n  ultraFast: Schema.Boolean,")
    )
    expect(audit(files, "src/chain")).toEqual(["src/chain/ModelCore.ts: layer 2 token ultraFast"])
  })

  it("catches mutant 3: a serializer copying settings into a generation", () => {
    const files = sources()
    const text = files.get("src/chain/Classifier.ts")!
    files.set(
      "src/chain/Classifier.ts",
      text.replace("  version\n})", "  version,\n  preferences: canonicalDigest(\"user\")\n})")
    )
    expect(audit(files, "src/chain")).toEqual(["src/chain/Classifier.ts: layer 2 token preference"])
    const state = line()
    const generation = { ...state.classifier.generation, preferences: { level: 0.99 } }
    expect(isStrict(Generation, generation)).toBe(false)
    expect(
      reduce(state, {
        tag: "Generation",
        trained: {
          generation,
          weights: state.classifier.base.weights,
          missingWeights: state.classifier.base.missingWeights,
          bias: 0,
          baseline: scoreHistogram([]),
          trainedAtOrder: 0,
          positives: 0,
          negatives: 0
        }
      }).facts
    ).toEqual(["invalid_event"])
  })

  it("flags host access, bare imports and dynamic imports", () => {
    expect(audit(new Map([["src/chain/X.ts", "const t = Date.now()"]]), "src/chain")).toEqual([
      "src/chain/X.ts: host access Date"
    ])
    expect(audit(new Map([["src/chain/X.ts", "import * as fs from \"fs\""]]), "src/chain")).toEqual([
      "src/chain/X.ts: import fs"
    ])
    expect(audit(new Map([["src/chain/X.ts", "const m = import(\"./Y.ts\")"]]), "src/chain")).toEqual([
      "src/chain/X.ts: host access import("
    ])
  })
})

describe("P07 boundary: policy-free determinism", () => {
  const world = simpleWorld(3)
  const commits = history(3)

  /** A host that carries (and ignores) a policy while driving Layer 1. */
  const host = (_policy: object): string => {
    let state = line()
    const trace: Array<string> = []
    for (const commit of commits) {
      const done = fold(state, commit, world, (need) => trace.push(canonicalDigest([need.key, need.demand])))
      if (done.tag !== "done") throw new Error(done.reason)
      trace.push(canonicalDigest(done.verdict))
      state = done.state
    }
    return canonicalDigest([trace, stateDigest(state)])
  }

  it("takes no policy argument", () => {
    expect([derive.length, resume.length, reduce.length]).toEqual([2, 3, 2])
  })

  it("produces bit-identical transitions and demands across 1,000 policy permutations", () => {
    let seed = 6301
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const expected = host({})
    for (let i = 0; i < 1000; i++) {
      const policy = {
        budget: Math.floor(next() * 1000),
        queueWidth: 1 + Math.floor(next() * 16),
        settlement: next() < 0.5,
        confidence: 0.9 + next() * 0.1,
        coldCadenceHours: Math.floor(next() * 72)
      }
      expect(host(policy)).toBe(expected)
    }
  })
})

describe("chain/Math", () => {
  it("matches @smthrs/crypto's SHA-256 and the WHATWG encoder byte for byte", () => {
    const encoder = new TextEncoder()
    const inputs = [
      "",
      "abc",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(64),
      "a".repeat(1000),
      "é",
      "€",
      "𝄞 clef",
      "中文"
    ]
    for (const input of inputs) {
      expect(sha256Text(input)).toBe(digestSync(input))
      expect(sha256Bytes(encoder.encode(input))).toBe(digestSync(input))
    }
    for (const lone of ["\ud800", "x\udc00y", "\ud800\ud800"]) {
      expect(sha256Text(lone)).toBe(sha256Bytes(encoder.encode(lone)))
    }
    expect(canonicalDigest({ b: 1, a: [1, { d: undefined, c: "x" }] })).toBe(
      digestSync("{\"a\":[1,{\"c\":\"x\"}],\"b\":1}")
    )
  })

  it("keeps every predictive caller on the same functions", () => {
    expect(Rules.canonicalDigest).toBe(canonicalDigest)
    expect(Rules.canonicalJson).toBe(canonicalJson)
    expect(Rules.compareText).toBe(compareText)
    expect(Cutoffs.wilsonLower95).toBe(wilsonLower95)
    expect(Cutoffs.riskDensityOf).toBe(riskDensityOf)
    expect(Prior.sigmoid).toBe(sigmoid)
    expect(Prior.logit).toBe(logit)
    expect(Prior.scoreHistogram).toBe(scoreHistogram)
    expect(Drift.populationStabilityIndex).toBe(populationStabilityIndex)
  })

  it("computes the statistics the classifier and cutoffs rely on", () => {
    expect(wilsonLower95(268, 268)).toBeGreaterThanOrEqual(0.99)
    expect(wilsonLower95(267, 267)).toBeLessThan(0.99)
    expect([wilsonLower95(0, 10), wilsonLower95(5, 0)]).toEqual([0, 0])
    expect(riskDensityOf(0.5, 4000, 0)).toBe(0.5)
    expect(riskDensityOf(0.5, 100, 1)).toBe(1)
    expect([sigmoid(25), sigmoid(-25), sigmoid(0)]).toEqual([1 - 1e-9, 1e-9, 0.5])
    expect(logit(0.5)).toBe(0)
    expect(logit(0)).toBeLessThan(-13)
    expect(scoreHistogram([])).toHaveLength(10)
    expect(scoreHistogram([0, 1, 0.55])).toEqual([1 / 3, 0, 0, 0, 0, 1 / 3, 0, 0, 0, 1 / 3])
    expect(populationStabilityIndex([0.5, 0.5], [0.5, 0.5])).toBe(0)
    expect(populationStabilityIndex([1, 0], [0, 1])).toBeGreaterThan(0.25)
    expect([toPpm(-1), toPpm(0.5), toPpm(2)]).toEqual([0, 500000, 1000000])
    expect(sortedUnique(["b", "a", "b"])).toEqual(["a", "b"])
    expect([compareText("a", "b"), compareText("b", "a"), compareText("a", "a")]).toEqual([-1, 1, 0])
    expect(canonicalJson(null)).toBe("null")
  })

  it("exports one barrel", () => {
    expect(typeof Chain.derive).toBe("function")
    expect(commitAt(0).oid).toBe("c0")
  })
})

describe("ports", () => {
  it("are Effect services a host provides", () => {
    const stored = new Map<string, Chain.State>()
    const outbox = new Map<string, Array<Chain.Requested>>()
    const journal: Ports.JournalShape = {
      load: (lineage) => Effect.succeed(stored.get(lineage) ?? null),
      commit: (step) => {
        const previous = stored.get(step.state.lineage)
        const before = previous === undefined ? step.before : stateDigest(previous)
        if (before !== step.before) {
          return Effect.fail(new Ports.JournalError({ reason: "conflict", lineage: step.state.lineage }))
        }
        stored.set(step.state.lineage, step.state)
        outbox.set(step.state.lineage, [...(outbox.get(step.state.lineage) ?? []), ...step.requests])
        return Effect.void
      },
      outbox: (lineage) => Effect.succeed(outbox.get(lineage) ?? []),
      acknowledge: (lineage, key) =>
        Effect.sync(() => void outbox.set(lineage, (outbox.get(lineage) ?? []).filter((r) => r.key !== key)))
    }
    const state = line()
    const program = Effect.gen(function*() {
      const j = yield* Ports.Journal
      yield* j.commit({
        before: "genesis",
        state,
        verdict: null,
        decision: null,
        requests: [{ key: "k", demand: { kind: "release", intent: "i" } }],
        facts: []
      })
      const conflict = yield* Effect.flip(
        j.commit({ before: "stale", state, verdict: null, decision: null, requests: [], facts: [] })
      )
      yield* j.acknowledge(state.lineage, "k")
      return { loaded: yield* j.load(state.lineage), pending: yield* j.outbox(state.lineage), conflict }
    })
    const result = Effect.runSync(program.pipe(Effect.provideService(Ports.Journal, journal)))
    expect(result.loaded).toBe(state)
    expect(result.pending).toEqual([])
    expect(result.conflict).toMatchObject({ _tag: "JournalError", reason: "conflict" })
    expect(new Ports.ObservationError({ reason: "missing_object", key: "k" })._tag).toBe("ObservationError")
    expect(new Ports.RunnerError({ reason: "lost", key: "k" })._tag).toBe("RunnerError")
    expect(new Ports.ManagedRefsError({ reason: "stale_fence", intent: "i" })._tag).toBe("ManagedRefsError")
    expect(new Ports.CacheAuthorityError({ reason: "rejected", key: "k" })._tag).toBe("CacheAuthorityError")
    expect([Ports.Observation.key, Ports.Runner.key, Ports.ManagedRefs.key, Ports.CacheAuthority.key]).toEqual([
      "smithers-ci/ports/Observation",
      "smithers-ci/ports/Runner",
      "smithers-ci/ports/ManagedRefs",
      "smithers-ci/ports/CacheAuthority"
    ])
  })
})
