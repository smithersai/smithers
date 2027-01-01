/**
 * The ports a local line's jobs run over: Smithers build as the runner (every cache read fenced by the line's
 * durable quarantine ledger, every lookup recorded into Layer 1 cache triage through `CacheFlow`), the cache
 * authority over that ledger, the managed-ref authority in the host's private repository, and the audit flow that
 * measures one named revision outside the leapfrog verifier (an interior revision, or a cold run of a safe one).
 * Every proof the line's runner issues is signed with the line's own signing key, made once and kept private under
 * the host's state directory.
 *
 * @since 1.0.0
 */

import { WebCrypto } from "@smthrs/crypto"
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import { randomBytes, randomUUID } from "node:crypto"
import * as Fs from "node:fs"
import { createRequire } from "node:module"
import * as Path from "node:path"
import { pathToFileURL } from "node:url"
import type { BuildEngine, QuarantineLedger } from "../adapters/Build.ts"
import { fileGenerations, type Generations, makeCacheAuthority, readScope } from "../adapters/Cache.ts"
import { commitInfo, git, materialize, readRef, removeWorktree } from "../adapters/Git.ts"
import { makeRefAuthority, type RefAuthority, refsOf } from "../adapters/RefAuthority.ts"
import { makeBuildRunner } from "../adapters/Runner.ts"
import type { StateStore } from "../adapters/State.ts"
import type { LineInit, Proof as CoreProof, ProofSigning, SigningKey, State } from "../chain/index.ts"
import {
  canonicalDigest,
  decodeStrict,
  initialState,
  Proof as ProofSchema,
  sha256Hex,
  subjectAt,
  subjectDigest,
  trustScopeOf
} from "../chain/index.ts"
import * as CacheFlow from "../execution/CacheFlow.ts"
import * as RepairFlow from "../execution/RepairFlow.ts"
import * as VerifyFlow from "../execution/VerifyFlow.ts"
import {
  CacheAuthority,
  CacheAuthorityError,
  Journal,
  type JournalError,
  Keyring,
  ManagedRefs,
  Observation,
  type ObservationShape,
  Runner,
  RunnerError,
  type RunnerShape
} from "../ports/index.ts"

/**
 * What a job works with.
 *
 * @category models
 * @since 1.0.0
 */
export interface JobContext {
  readonly checkout: string
  readonly stateDir: string
  readonly init: LineInit
  readonly lineage: string
  readonly l1: StateStore
  readonly observation: ObservationShape
  /** The host's platform, such as `darwin-arm64`, every checkout is inspected and run on. */
  readonly platform: string
  readonly issuer: string
  readonly buildFrom: string
  readonly environment: Readonly<Record<string, string>>
  readonly now: () => number
}

/**
 * The durable cache generations of the host's lines, beside the quarantine ledger: a line reads `local-1` until its
 * first quarantine, and each applied quarantine opens the next, so every later cache read misses what the fenced
 * generation published.
 *
 * @category cache
 * @since 1.0.0
 * @throws {never}
 */
export const generationsOf = (context: JobContext): Generations =>
  fileGenerations(Path.join(context.stateDir, "quarantine", "generations"), "local-")

/**
 * The flow engine every local job runs on.
 *
 * @category layers
 * @since 1.0.0
 */
export const engine = Layer.mergeAll(FlowEngine.layerMemory, WebCrypto.layer, Flow.layerExecutionIds(Flow.derived))

/**
 * The line's latest committed state, or its initial state before the first step. Only a line with no committed step
 * is absent: a journal that cannot be read or whose state is corrupt fails, never reads as a new line.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const loadState = (context: JobContext): Effect.Effect<State, JournalError> =>
  Effect.map(context.l1.journal.load(context.lineage), (state) => state ?? initialState(context.init))

/**
 * The private repository of the line.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const gitDirOf = (context: JobContext): string => Path.join(context.stateDir, "git")

/**
 * Load the durable quarantine ledger of Smithers build, kept under the host's state directory.
 *
 * @category cache
 * @since 1.0.0
 * @throws {never}
 */
export const loadLedger = (from: string, directory: string): Effect.Effect<QuarantineLedger, string> =>
  Effect.tryPromise({
    try: async () => {
      const require = createRequire(Path.join(from, "noop.js"))
      const module = await import(pathToFileURL(require.resolve("@smthrs/build-cli/CacheQuarantine")).href) as {
        readonly fileLedger: (directory: string) => QuarantineLedger
      }
      return module.fileLedger(directory)
    },
    catch: (cause) => String(cause)
  })

const StoredKey = Schema.Struct({ keyId: Schema.NonEmptyString, secret: Schema.String.check(Schema.isMinLength(64)) })
const decodeKey = decodeStrict(Schema.fromJsonString(StoredKey))

/**
 * The line's proof signing key for its issuer: made once from 32 random bytes and kept in a file only the host's
 * user can read, so every later job of the line signs and verifies with the same key. Two jobs making it at once
 * keep whichever was linked first. Fails when the key cannot be read, made or decoded; never answers a new key for a
 * line that has one.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const signingKeyOf = (
  context: Pick<JobContext, "stateDir" | "issuer">
): Effect.Effect<SigningKey, string> =>
  Effect.try({
    try: () => {
      const directory = Path.join(context.stateDir, "keys")
      const file = Path.join(directory, "proof-signing.json")
      if (!Fs.existsSync(file)) {
        Fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
        const secret = randomBytes(32).toString("hex")
        const temporary = `${file}.${randomUUID()}.tmp`
        Fs.writeFileSync(temporary, JSON.stringify({ keyId: `proof-key-${sha256Hex(secret).slice(0, 24)}`, secret }), {
          mode: 0o600,
          flag: "wx"
        })
        try {
          Fs.linkSync(temporary, file)
        } catch (cause) {
          if (!(cause instanceof Error && "code" in cause && cause.code === "EEXIST")) throw cause
        } finally {
          Fs.rmSync(temporary, { force: true })
        }
      }
      const stored = decodeKey(Fs.readFileSync(file, "utf8"))
      if (!stored.ok) throw new Error("the line's signing key is unreadable")
      return { issuer: context.issuer, ...stored.value }
    },
    catch: (cause) => `signing_key:${cause instanceof Error ? cause.message : String(cause)}`
  })

/**
 * The signing policy a line's proofs are verified under: every proof signed with the line's key.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const signingOf = (key: SigningKey): ProofSigning => ({ required: true, keys: [key] })

/**
 * The managed-ref authority of the line, in the host's private repository.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const refAuthorityOf = (context: JobContext): RefAuthority =>
  makeRefAuthority({
    db: context.l1.db,
    gitDir: gitDirOf(context),
    lineage: context.lineage,
    owner: context.issuer,
    scratch: Path.join(context.stateDir, "scratch"),
    // A line whose state cannot be read orders nothing, so the authority refuses the replacement as unavailable.
    orderOf: (oid) => {
      const loaded = Effect.runSync(Effect.result(loadState(context)))
      if (loaded._tag === "Failure") return undefined
      return loaded.success.spine.find((entry) => entry.oid === oid)?.order ??
        loaded.success.held.find((commit) => commit.oid === oid)?.order
    }
  })

/**
 * Move the managed ref to the line's unsafe head; answers why it could not, or `null`.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const followUnsafe = (context: JobContext, refs: RefAuthority): Effect.Effect<string | null, JournalError> =>
  Effect.gen(function*() {
    const state = yield* loadState(context)
    const tip = state.unsafeHead
    if (tip === null || state.headLock !== null) return null
    const current = yield* Effect.orElseSucceed(readRef(gitDirOf(context), refsOf(context.lineage).managed), () => null)
    if (current === tip) return null
    const moved = yield* Effect.result(refs.advance(current, tip))
    return moved._tag === "Failure" ? moved.failure.reason : null
  })

/**
 * A fresh private directory of one attempt under the line's work directory, named after `name` and unique to the
 * attempt, so two attempts at one commit never share or clobber a tree. It is removed when the attempt's scope
 * closes, whatever the attempt's outcome.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const attemptDirectory = (
  context: JobContext,
  name: string
): Effect.Effect<string, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => Path.join(context.stateDir, "work", `${name}-${randomUUID()}`)),
    (directory) => Effect.ignore(removeWorktree(gitDirOf(context), directory))
  )

/**
 * A private clean checkout of one commit for one attempt, removed when the attempt ends.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const attemptCheckout = (context: JobContext, oid: string): Effect.Effect<string, RunnerError, Scope.Scope> =>
  Effect.gen(function*() {
    const directory = yield* attemptDirectory(context, oid)
    yield* Effect.mapError(
      materialize(gitDirOf(context), oid, directory),
      () => new RunnerError({ reason: "unavailable", key: oid })
    )
    return directory
  })

/**
 * A private clean checkout of `base` with `apply` cherry-picked in order and then `revert` reverted, for the
 * counterfactual probes of a bisection (the tip without the suspect, the suspect alone on the anchor); one attempt's
 * own, removed when the attempt ends.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const counterfactualOf = (
  context: JobContext,
  base: string,
  apply: ReadonlyArray<string>,
  revert: ReadonlyArray<string>
): Effect.Effect<string, RunnerError, Scope.Scope> => {
  const gitDir = gitDirOf(context)
  const key = canonicalDigest(["counterfactual", base, apply, revert])
  return Effect.gen(function*() {
    const directory = yield* attemptDirectory(context, `cf-${key.slice(0, 24)}`)
    yield* materialize(gitDir, base, directory)
    for (const oid of apply) {
      const merge = (yield* commitInfo(gitDir, oid)).parents.length > 1
      yield* git(["cherry-pick", "--allow-empty", ...(merge ? ["-m", "1"] : []), oid], { cwd: directory })
    }
    // A revert creates a new commit. Use the factory identity even on a host with no Git profile.
    const author = { GIT_AUTHOR_NAME: "smithers-ci", GIT_AUTHOR_EMAIL: "ci@smithers.invalid" }
    for (const oid of revert) yield* git(["revert", "--no-edit", oid], { cwd: directory, env: author })
    return directory
  }).pipe(Effect.mapError(() => new RunnerError({ reason: "unavailable", key })))
}

const noAgent = (key: string) => Effect.fail(new CacheAuthorityError({ reason: "unavailable", key }))

/**
 * Everything a verification, audit or repair runs on, for one line and one Smithers build.
 *
 * @category layers
 * @since 1.0.0
 * @throws {never}
 */
export const runtimeOf = (
  context: JobContext,
  build: BuildEngine,
  ledger: QuarantineLedger,
  signer: SigningKey,
  scope: State,
  measured: (proof: CoreProof) => void,
  cold = false
) => {
  const authority = makeCacheAuthority({
    issuer: context.issuer,
    generations: generationsOf(context),
    ledgers: [ledger],
    cleanups: [],
    // No model runs on the local host: fix proposals and recurrence questions answer unavailable, never silenced.
    agent: { proposeFix: (demand) => noAgent(demand.caseId), judge: (demand) => noAgent(demand.fingerprint) },
    shadowOf: noAgent
  })
  const ports = Layer.mergeAll(
    engine,
    Layer.succeed(Journal, context.l1.journal),
    Layer.succeed(CacheAuthority, authority),
    Layer.succeed(Keyring, [signer])
  )
  const cacheLayer = CacheFlow.layer.pipe(Layer.provideMerge(ports))
  const decode = decodeStrict(ProofSchema)
  const base = makeBuildRunner({
    engine: build,
    issuer: context.issuer,
    signer,
    hostStateDir: context.stateDir,
    environment: context.environment,
    quarantine: { ledger, scope: () => readScope(generationsOf(context), trustScopeOf(scope)) },
    platform: context.platform,
    state: () =>
      Effect.mapError(loadState(context), (error) => new RunnerError({ reason: "unavailable", key: error.reason })),
    checkoutOf: (oid) => attemptCheckout(context, oid),
    counterfactual: (base, apply, revert) => counterfactualOf(context, base, apply, revert),
    // Every lookup enters Layer 1 cache triage; a lookup that cannot be recorded fails the measurement.
    record: (records) =>
      Effect.orDie(
        Effect.forEach(records, (lookup) =>
          CacheFlow.CacheFlow.execute({ lineage: context.lineage, issuer: context.issuer, lookup }).pipe(
            Effect.provide(cacheLayer)
          ), { discard: true })
      )
  })
  const runner: RunnerShape = {
    ...base,
    // A cold request runs every measurement of the job fresh, the leapfrog verifier's included.
    measure: (key, demand) =>
      Effect.tap(base.measure(key, { ...demand, fresh: demand.fresh || cold }), (reply) =>
        Effect.sync(() => {
          const decoded = decode(reply.payload)
          if (decoded.ok) measured(decoded.value)
        }))
  }
  const refs = refAuthorityOf(context)
  return Layer.mergeAll(VerifyFlow.layer, RepairFlow.layer, CacheFlow.layer, auditLayer).pipe(
    Layer.provideMerge(Layer.mergeAll(
      ports,
      Layer.succeed(Runner, runner),
      Layer.succeed(ManagedRefs, refs),
      Layer.succeed(Observation, context.observation)
    ))
  )
}

const decodeProof = decodeStrict(ProofSchema)

/**
 * Measure one named revision of the line with every planned unit, fresh when `cold`, without touching its heads.
 *
 * @category audits
 * @since 1.0.0
 * @throws {never}
 */
export const audit = (
  lineage: string,
  oid: string,
  cold: boolean,
  run: number
): Effect.Effect<CoreProof, string, Journal | Runner> =>
  Effect.gen(function*() {
    const journal = yield* Journal
    const runner = yield* Runner
    const state = yield* Effect.mapError(journal.load(lineage), (error) => `journal:${error.reason}`)
    const entry = state?.spine.find((candidate) => candidate.oid === oid)
    if (state === null || state === undefined || entry === undefined) return yield* Effect.fail("off_line")
    const subject = subjectDigest(subjectAt(state, entry))
    const units = entry.units.map((unit) => unit.id)
    const key = canonicalDigest(["local-audit", lineage, oid, cold, run, state.seq])
    const reply = yield* Effect.mapError(
      runner.measure(key, { kind: "measure", subject, units, fresh: cold }),
      (error) => `runner:${error.reason}`
    )
    const decoded = decodeProof(reply.payload)
    return decoded.ok ? decoded.value : yield* Effect.fail("no_proof")
  })

/**
 * The durable step measuring one named revision.
 *
 * @category flows
 * @since 1.0.0
 */
export const AuditStep = Action.make("ci/local/AuditStep", {
  payload: { lineage: Schema.NonEmptyString, oid: Schema.NonEmptyString, cold: Schema.Boolean, run: Schema.Int },
  success: ProofSchema,
  error: Schema.String
})

/**
 * The durable flow measuring one named revision of a local line.
 *
 * @category flows
 * @since 1.0.0
 */
export const AuditFlow = Flow.make("ci/local/audit", {
  description: "Measure one named revision of a local line with every planned unit, fresh when cold.",
  modelInvocable: false,
  payload: { lineage: Schema.NonEmptyString, oid: Schema.NonEmptyString, cold: Schema.Boolean, run: Schema.Int },
  success: ProofSchema,
  error: Schema.String,
  body: Node.capture({}, (payload) => AuditStep.call(payload))
})

const auditLayer = Interpreter.layerWithImplementations(
  AuditFlow,
  AuditStep.toLayer(({ cold, lineage, oid, run }) => audit(lineage, oid, cold, run))
)
