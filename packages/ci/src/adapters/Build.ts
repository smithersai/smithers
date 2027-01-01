/**
 * The build adapter: materializes a lowered graph as a private, read-only,
 * content-addressed workspace bundle outside every checkout and runs it with
 * Smithers build under `--workspace-file <bundle> --ignore-repo-declarations`,
 * so a repository's own `PACKAGE.ts`, `PACKAGE.vibe`, workspace files and
 * `.smithers/` modules are never walked or evaluated in synthesized mode.
 *
 * Smithers build is loaded at run time from the host's installation (never a
 * static dependency of this package). Its attested evidence becomes a Layer 1
 * proof, and its cache lookup emissions become structured
 * `CacheLookupRecord`s for cache triage.
 *
 * @since 1.0.0
 */

import * as ExecutionEvidence from "@smthrs/targets/ExecutionEvidence"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { createHash, randomUUID } from "node:crypto"
import * as Fs from "node:fs"
import { createRequire } from "node:module"
import * as Os from "node:os"
import * as Path from "node:path"
import { pathToFileURL } from "node:url"
import type {
  CacheLookupRecord,
  CacheSignalEvent,
  Graph,
  PlannedUnit,
  Proof,
  ProofRecord,
  Result as Row,
  SigningKey,
  Subject
} from "../chain/index.ts"
import {
  canonicalDigest,
  coverageOf,
  decodeStrict,
  EMPTY_OUTPUTS,
  failureFingerprint,
  proofId,
  sign
} from "../chain/index.ts"
import { type Bundle, lowerGraph } from "../generate/Render.ts"

/**
 * Why a synthesized build could not run or was refused.
 *
 * @category errors
 * @since 1.0.0
 */
export class BuildError extends Data.TaggedError("BuildError")<{
  readonly reason: "unavailable" | "unsupported" | "repo_declarations" | "evidence" | "io"
  readonly detail: string
}> {}

/**
 * The trust partition and key generation a run's cache reads and publications are fenced under.
 *
 * @category models
 * @since 1.0.0
 */
export interface QuarantineScope {
  readonly partition: string
  readonly generation: string
}

/**
 * A durable quarantine ledger, structurally Smithers build's `CacheQuarantine.Ledger`.
 *
 * @category models
 * @since 1.0.0
 */
export interface QuarantineLedger {
  readonly fenced: (scope: QuarantineScope, key: string) => Promise<boolean>
  readonly quarantineKey: (scope: QuarantineScope, key: string, reason: string) => Promise<void>
  readonly quarantineGeneration: (scope: QuarantineScope, reason: string) => Promise<void>
}

/**
 * The quarantine a synthesized run is fenced by. Its scope is read when each run starts, so a run reads the
 * generation current then, never one a quarantine has since fenced.
 *
 * @category models
 * @since 1.0.0
 */
export interface Quarantine {
  readonly ledger: QuarantineLedger
  readonly scope: () => Promise<QuarantineScope>
}

/**
 * What a synthesized run asks Smithers build for, its quarantine scope resolved.
 *
 * @category models
 * @since 1.0.0
 */
export interface SynthesizedRequest {
  readonly targets: ReadonlyArray<string>
  readonly workspaceFile: string
  readonly ignoreRepoDeclarations: true
  readonly cache: boolean
  readonly quarantine?: { readonly ledger: QuarantineLedger; readonly scope: QuarantineScope } | undefined
}

/**
 * The attested evidence of one synthesized run and the quarantine generation its cache reads were fenced under
 * (`null` for a run with no quarantine).
 *
 * @category models
 * @since 1.0.0
 */
export type RunEvidence = ExecutionEvidence.ExecutionEvidence & { readonly generation: string | null }

/**
 * The part of Smithers build this adapter drives.
 *
 * @category models
 * @since 1.0.0
 */
export interface BuildEngine {
  readonly discover: (
    root: string,
    options: { readonly workspaceFile: string; readonly ignoreRepoDeclarations: true }
  ) => Promise<{ readonly packageFiles: ReadonlyArray<string>; readonly ignoreRepoDeclarations?: true | undefined }>
  readonly runWithEvidence: (
    host: { readonly workspace: string; readonly environment: Readonly<Record<string, string>> },
    request: SynthesizedRequest
  ) => Promise<{ readonly evidence: unknown }>
}

/**
 * Load Smithers build from the installation `from` resolves (a file or directory path inside it).
 *
 * @category engines
 * @since 1.0.0
 * @throws {never}
 */
export const loadBuildEngine = (from: string): Effect.Effect<BuildEngine, BuildError> =>
  Effect.tryPromise({
    try: async () => {
      const require = createRequire(Path.join(from, "noop.js"))
      const load = (specifier: string): Promise<Readonly<Record<string, unknown>>> =>
        import(pathToFileURL(require.resolve(specifier)).href)
      const build = await load("@smthrs/build-cli/Build")
      const discovery = await load("@smthrs/build-cli/PackageDiscovery")
      const engine: BuildEngine = {
        discover: discovery["discover"] as BuildEngine["discover"],
        runWithEvidence: build["runWithEvidence"] as BuildEngine["runWithEvidence"]
      }
      return engine
    },
    catch: (cause) => new BuildError({ reason: "unavailable", detail: String(cause) })
  })

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex")

/**
 * Lower `graph` and publish its bundle read-only under the host's state directory; an existing bundle is reused
 * only when its bytes still verify.
 *
 * @category bundles
 * @since 1.0.0
 * @throws {never}
 */
export const materializeBundle = (
  graph: Graph,
  location: { readonly hostStateDir: string; readonly tenant: string; readonly repo: string }
): Effect.Effect<Bundle, BuildError> =>
  Effect.gen(function*() {
    const lowered = lowerGraph(graph, location)
    if (Result.isFailure(lowered)) {
      return yield* new BuildError({ reason: "unsupported", detail: lowered.failure.message })
    }
    const bundle = lowered.success
    yield* Effect.try({
      try: () => {
        const present = Fs.existsSync(bundle.path) && sha256(Fs.readFileSync(bundle.path, "utf8")) === bundle.digest
        if (present) return
        Fs.mkdirSync(Path.dirname(bundle.path), { recursive: true })
        const temporary = `${bundle.path}.${randomUUID()}.tmp`
        // A torn write is caught where every read starts: the bytes are verified against the digest in the name.
        Fs.writeFileSync(temporary, bundle.content, { mode: 0o444, flag: "wx" })
        Fs.rmSync(bundle.path, { force: true })
        Fs.renameSync(temporary, bundle.path)
      },
      catch: (cause) => new BuildError({ reason: "io", detail: String(cause) })
    })
    return bundle
  })

const decodeEvidence = decodeStrict(ExecutionEvidence.ExecutionEvidence)

/**
 * The environment variables of the compiler, package and test caches a cold run gives a directory of its own, so
 * nothing a tool cached on an earlier run can answer a cold measurement.
 *
 * @category runs
 * @since 1.0.0
 */
export const COLD_TOOL_CACHES = [
  "GOCACHE",
  "GOMODCACHE",
  "CARGO_TARGET_DIR",
  "UV_CACHE_DIR",
  "PIP_CACHE_DIR",
  "BUN_INSTALL_CACHE_DIR",
  "npm_config_cache"
] as const

/**
 * The environment of a cold run: `environment` with every tool cache of {@link COLD_TOOL_CACHES} moved into its own
 * directory under `directory`, the attempt's fresh one.
 *
 * @category runs
 * @since 1.0.0
 * @throws {never}
 */
export const coldEnvironment = (
  environment: Readonly<Record<string, string>>,
  directory: string
): Readonly<Record<string, string>> => ({
  ...environment,
  ...Object.fromEntries(COLD_TOOL_CACHES.map((name) => [name, Path.join(directory, name.toLowerCase())]))
})

/**
 * A fresh, private directory for one cold attempt's tool caches, removed when the attempt's scope closes whatever
 * its outcome.
 */
const coldCaches = Effect.acquireRelease(
  Effect.try({
    try: () => Fs.mkdtempSync(Path.join(Os.tmpdir(), "smithers-ci-cold-")),
    catch: (cause) => new BuildError({ reason: "io", detail: String(cause) })
  }),
  (directory) => Effect.sync(() => Fs.rmSync(directory, { recursive: true, force: true }))
)

/**
 * Run a bundle's targets against a checkout, never reading the checkout's own declarations. A cold run (`cache:
 * false`) runs with its tool caches in a fresh directory of its own, removed when the run ends.
 *
 * @category runs
 * @since 1.0.0
 * @throws {never}
 */
export const runSynthesized = (
  engine: BuildEngine,
  options: {
    readonly checkout: string
    readonly bundle: Bundle
    readonly targets: ReadonlyArray<string>
    readonly cache: boolean
    readonly environment: Readonly<Record<string, string>>
    readonly quarantine?: Quarantine | undefined
  }
): Effect.Effect<RunEvidence, BuildError> =>
  Effect.gen(function*() {
    const unavailable = (cause: unknown) => new BuildError({ reason: "unavailable", detail: String(cause) })
    const discovery = yield* Effect.tryPromise({
      try: () =>
        engine.discover(options.checkout, { workspaceFile: options.bundle.path, ignoreRepoDeclarations: true }),
      catch: unavailable
    })
    if (discovery.ignoreRepoDeclarations !== true || discovery.packageFiles.length > 0) {
      return yield* new BuildError({ reason: "repo_declarations", detail: discovery.packageFiles.join(", ") })
    }
    const quarantine = options.quarantine
    // A generation that cannot be read runs nothing: no read is fenced under a generation a quarantine replaced.
    const fenced = quarantine === undefined
      ? undefined
      : { ledger: quarantine.ledger, scope: yield* Effect.tryPromise({ try: quarantine.scope, catch: unavailable }) }
    const environment = options.cache ? options.environment : coldEnvironment(options.environment, yield* coldCaches)
    const attested = yield* Effect.tryPromise({
      try: () =>
        engine.runWithEvidence({ workspace: options.checkout, environment }, {
          targets: options.targets,
          workspaceFile: options.bundle.path,
          ignoreRepoDeclarations: true,
          cache: options.cache,
          ...(fenced === undefined ? {} : { quarantine: fenced })
        }),
      catch: unavailable
    })
    const decoded = decodeEvidence(attested.evidence)
    if (!decoded.ok) return yield* new BuildError({ reason: "evidence", detail: "contradictory execution evidence" })
    return { ...decoded.value, generation: fenced?.scope.generation ?? null }
  }).pipe(Effect.scoped)

const unitOf = (label: string): string => label.slice(label.lastIndexOf(":") + 1)

/**
 * Where a run's lookups belong in Layer 1.
 *
 * @category models
 * @since 1.0.0
 */
export interface LookupContext {
  readonly lineage: string
  readonly epoch: number
  readonly oid: string
  readonly decisionId: string
  readonly obligationOf: (unit: string) => string
}

const outcomes = { hit: "hit", miss: "miss", bypassed: "bypass", fenced: "not_executed" } as const

/**
 * The witness digest of a lookup or target whose execution recorded no reads beside a stored output.
 *
 * @category evidence
 * @since 1.0.0
 */
export const NO_WITNESS: string = canonicalDigest(["witness", "none"])

type Lookup = ExecutionEvidence.ExecutionEvidence["lookups"][number]

/**
 * The actionable signal a lookup carries by itself: a result the cache was expected to reuse and could not (a stored
 * entry refused, records missing from the content store) is an unexpected miss, grouped by the engine's stable cause
 * fingerprint. Expected misses (a first run, changed inputs), bypasses and fences carry none.
 */
const signalOf = (lookup: Lookup, context: LookupContext): CacheSignalEvent | undefined =>
  lookup.cause.kind !== "not_reused" || !lookup.expectedReuse ? undefined : {
    severity: "non_catastrophic",
    kind: "unexpected_cache_miss",
    source: lookup.source,
    decisionId: context.decisionId,
    epoch: context.epoch,
    oid: context.oid,
    target: unitOf(lookup.label),
    causeFingerprint: lookup.cause.fingerprint,
    // Decoded evidence explains every result it did not reuse.
    notReusedReason: lookup.notReusedReason!,
    detail: "a result expected to be reused was not"
  }

/**
 * Every cache lookup of a run as a structured Layer 1 record, expected hits and misses included. Each record keeps
 * what ties it to the line's truth: the key the cache was asked under, the outputs it replayed or stored, whether and
 * why it was published, and the quarantine generation the run read; an actionable cause becomes its signal.
 *
 * @category evidence
 * @since 1.0.0
 * @throws {never}
 */
export const lookupRecords = (
  evidence: ExecutionEvidence.ExecutionEvidence & { readonly generation?: string | null | undefined },
  context: LookupContext
): ReadonlyArray<CacheLookupRecord> =>
  evidence.lookups.map((lookup) => {
    const signal = signalOf(lookup, context)
    return {
      lineage: context.lineage,
      epoch: context.epoch,
      oid: context.oid,
      decisionId: context.decisionId,
      source: lookup.source,
      obligation: context.obligationOf(unitOf(lookup.label)),
      target: unitOf(lookup.label),
      keyClass: lookup.keyClass,
      inputFingerprint: lookup.inputFingerprint,
      expectedReuse: lookup.expectedReuse,
      actualOutcome: outcomes[lookup.outcome],
      notReusedReason: lookup.notReusedReason ?? null,
      witnessDigest: lookup.witnessDigest ?? NO_WITNESS,
      attempt: evidence.session,
      ...(signal === undefined ? {} : { signal }),
      key: lookup.key,
      plannedKey: lookup.plannedKey,
      cause: { kind: lookup.cause.kind, fingerprint: lookup.cause.fingerprint },
      publication: lookup.publication,
      notStoredFingerprint: lookup.notStoredFingerprint ?? null,
      // Decoded evidence names exactly one settled target for every lookup.
      outputs: evidence.targets.find((target) => target.label === lookup.label)!.outputs,
      generation: evidence.generation ?? null
    }
  })

/**
 * What a proof of a run attests beyond its evidence.
 *
 * @category models
 * @since 1.0.0
 */
export interface ProofContext {
  readonly subject: Subject
  /** The units the subject planned; `complete(p, current)` checks each row against them. */
  readonly units: ReadonlyArray<PlannedUnit>
  readonly required: ReadonlyArray<string>
  readonly issuer: string
  readonly issuedSeq: number
  readonly fresh: boolean
  /** Each unit's effective inputs as observed on the checkout the run executed, never copied from the plan. */
  readonly observed: ReadonlyMap<string, string>
  /** The line's unrevoked proofs, where a cache hit finds the proof that produced what it replayed. */
  readonly proofs: ReadonlyArray<ProofRecord>
  /** The issuer's signing key; every proof is signed with it when present. */
  readonly signer?: SigningKey | undefined
}

/**
 * Whether a run measurably read no cache: it asked for none, counted zero cache reads, reused no target and looked
 * nothing up in a cache. A run whose reads were not counted is never cold.
 *
 * @category evidence
 * @since 1.0.0
 * @throws {never}
 */
export const measuredCold = (evidence: ExecutionEvidence.ExecutionEvidence): boolean =>
  evidence.cold && evidence.cacheReads === 0 && evidence.targets.every((target) => target.status !== "reused") &&
  evidence.lookups.every((lookup) => lookup.outcome !== "hit" && lookup.outcome !== "miss")

const tryOf = { passed_fresh: "pass", reused: "pass", failed: "fail", cancelled: "infra" } as const

type Target = ExecutionEvidence.ExecutionEvidence["targets"][number]

/**
 * The attempts of a target as a proof row's tries and exit: each attempt the engine recorded (a skipped attempt ran
 * nothing and is no try), and the exit of the one it settled with. Evidence without attempts says only how the
 * target settled.
 */
const attemptsOf = (target: Target): { readonly tries: Row["tries"]; readonly exit: number } => {
  const failed = target.status === "failed" ? 1 : 0
  if (target.attempts === undefined) {
    return {
      tries: target.status === "passed_fresh" || target.status === "reused"
        ? ["pass"]
        : target.status === "failed"
        ? ["fail"]
        : [],
      exit: failed
    }
  }
  return {
    tries: target.attempts.flatMap((attempt) => attempt.status === "skipped" ? [] : [tryOf[attempt.status]]),
    // Decoded evidence has at least one attempt, the last being the one the target settled with.
    exit: target.attempts.at(-1)!.exitCode ?? failed
  }
}

/**
 * The latest unrevoked proof of the subject's trust that proved `unit` under `key` with `outputs`, or `null`.
 *
 * @category evidence
 * @since 1.0.0
 * @throws {never}
 */
export const sourceOf = (
  proofs: ReadonlyArray<ProofRecord>,
  trust: string,
  row: { readonly unit: string; readonly key: string; readonly outputs: string }
): string | null =>
  [...proofs].reverse().find((proof) =>
    proof.trust === trust &&
    proof.proved.some((proved) => proved.unit === row.unit && proved.key === row.key && proved.outputs === row.outputs)
  )?.id ?? null

/**
 * The Layer 1 proof of an attested run. Nothing is copied from the plan: each row carries the inputs observed on
 * the executed checkout (the engine's own effective-input digest when the unit was not observed, which no plan
 * matches), the resolved key and status the engine recorded, and the outputs it stored or replayed. A target that
 * stored nothing carries `EMPTY_OUTPUTS`, which the engine attests with an explicit `null`. A hit names the proof
 * that produced what it replayed. Each row's tries and exit are the attempts the engine recorded. The proof is
 * fresh only when the run was asked to be and measurably read no cache, whatever was asked, and it is signed when
 * the context carries the issuer's key. `complete(p, current)` decides what the proof proves.
 *
 * @category evidence
 * @since 1.0.0
 * @throws {never}
 */
export const proofOf = (evidence: ExecutionEvidence.ExecutionEvidence, context: ProofContext): Proof => {
  const rows: ReadonlyArray<Row> = evidence.targets.map((target) => {
    const unit = unitOf(target.label)
    const outputs = target.outputs ?? EMPTY_OUTPUTS
    return {
      unit,
      inputs: context.observed.get(unit) ?? target.inputs,
      key: target.key,
      status: target.status,
      attempt: evidence.session,
      ...attemptsOf(target),
      outputs,
      witness: target.witness ?? NO_WITNESS,
      sourceProof: target.status === "reused"
        ? sourceOf(context.proofs, context.subject.trust, { unit, key: target.key, outputs })
        : null,
      // Every red row names the run's failure the way a reconciliation probe names it: its failing units.
      failure: target.status === "failed"
        ? failureFingerprint(evidence.targets.filter((t) => t.status === "failed").map((t) => unitOf(t.label)))
        : null
    }
  })
  const body = {
    subject: context.subject,
    required: [...context.required],
    rows: [...rows],
    receipt: { digest: evidence.receipt, ok: evidence.ok, units: rows.length },
    coverage: coverageOf(rows),
    recorder: canonicalDigest(["evidence", evidence.request, evidence.session]),
    fresh: context.fresh && measuredCold(evidence),
    processExit: evidence.ok ? 0 : 1,
    issuer: context.issuer,
    issuedSeq: context.issuedSeq
  }
  return context.signer === undefined ? { ...body, id: proofId(body) } : sign(body, context.signer)
}
