/**
 * The runner port over Smithers build: a measurement runs every planned unit
 * of a subject through the private bundle with attested evidence and answers
 * its proof; a reconciliation probe runs the graph cold at one commit, or at
 * the counterfactual tree its demand names, and answers pass, fail (with the
 * `failureFingerprint` of its failing units) or infra. Every
 * cache lookup of a measurement is handed to Layer 1 as a structured record.
 *
 * Each commit runs under its own graph: the graph its spine entry was planned
 * over, re-planned from the commit's own tree on the host's platform when the
 * line has moved to a newer graph since, and a counterfactual tree under the
 * graph planned over that tree. A commit whose re-planned graph is not the one
 * it was derived with is never run under another.
 *
 * Every cold run (a fresh measurement, every probe) gets tool caches of its
 * own from `runSynthesized`, and a measurement's proof is fresh only when its
 * evidence shows it read no cache. With a signing key, every proof is signed.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type { CacheLookupRecord, Graph, Inspection, Obligation, SigningKey, State } from "../chain/index.ts"
import {
  answer,
  failureFingerprint,
  freeze,
  graphDigest,
  makeGraph,
  requiredOf,
  subjectAt,
  subjectDigest
} from "../chain/index.ts"
import { RunnerError, type RunnerShape } from "../ports/index.ts"
import {
  type BuildEngine,
  lookupRecords,
  materializeBundle,
  proofOf,
  type Quarantine,
  runSynthesized
} from "./Build.ts"
import { git } from "./Git.ts"
import { type HostTools, inspectionOf, readTree } from "./Observation.ts"

/**
 * What the build runner needs from its host.
 *
 * @category models
 * @since 1.0.0
 */
export interface BuildRunnerOptions {
  readonly engine: BuildEngine
  readonly issuer: string
  /** The issuer's proof signing key; every measurement's proof is signed with it when present. */
  readonly signer?: SigningKey | undefined
  /** The host's platform (`<os>-<arch>`, such as `darwin-arm64`) every checkout is inspected on. */
  readonly platform: string
  /** The host's tool versions every checkout is inspected with, as the host's observation inspects it. */
  readonly hostTools?: HostTools | undefined
  readonly hostStateDir: string
  readonly environment: Readonly<Record<string, string>>
  /** The line's latest committed state. */
  readonly state: () => Effect.Effect<State, RunnerError>
  /** A private checkout of one commit for one attempt, released when the attempt's scope closes. */
  readonly checkoutOf: (oid: string) => Effect.Effect<string, RunnerError, Scope.Scope>
  /** Where the lookups of a measurement go. */
  readonly record: (records: ReadonlyArray<CacheLookupRecord>) => Effect.Effect<void>
  /** Fences every cache read and publication of a run with the line's trust-scoped quarantine. */
  readonly quarantine?: Quarantine | undefined
  /**
   * The inspection of a checkout before the run, by default its own committed Git tree on {@link platform} when the
   * checkout is clean; `null` when it cannot be read. Each unit's effective inputs come from it (a unit it does not
   * observe carries no planned inputs into its proof), and so does the graph of a commit the line no longer plans.
   */
  readonly inspect?: ((checkout: string) => Effect.Effect<Inspection | null>) | undefined
  /**
   * A private checkout of a counterfactual tree: `base` with `apply` cherry-picked in order and `revert` reverted.
   * Without it a counterfactual reconciliation probe answers `infra`.
   */
  readonly counterfactual?:
    | ((
      base: string,
      apply: ReadonlyArray<string>,
      revert: ReadonlyArray<string>
    ) => Effect.Effect<string, RunnerError, Scope.Scope>)
    | undefined
}

/**
 * The inspection of a clean Git checkout, read from its own committed tree on `platform` exactly as the host's
 * observation plans it; `null` when the checkout is dirty or unreadable, so nothing is attested.
 *
 * @category observation
 * @since 1.0.0
 * @throws {never}
 */
export const inspectCheckout = (
  checkout: string,
  platform: string,
  hostTools?: HostTools
): Effect.Effect<Inspection | null> =>
  Effect.gen(function*() {
    const dirty = yield* git(["status", "--porcelain", "--untracked-files=all"], { cwd: checkout })
    if (dirty.length > 0) return null
    const tree = yield* git(["rev-parse", "HEAD^{tree}"], { cwd: checkout })
    const gitDir = yield* git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: checkout })
    return inspectionOf(yield* readTree(gitDir, tree), platform, hostTools)
  }).pipe(Effect.orElseSucceed(() => null))

/**
 * Each unit's effective inputs in an inspection; none without one.
 *
 * @category observation
 * @since 1.0.0
 * @throws {never}
 */
export const inputsOf = (inspection: Inspection | null): ReadonlyMap<string, string> =>
  new Map((inspection?.units ?? []).map((unit) => [unit.id, unit.inputs]))

/**
 * The graph a commit was planned over: the line's latest graph when it is that one, else the graph re-planned from
 * the commit's own inspection under its frozen obligations and rules; `null` when neither is it.
 *
 * @category observation
 * @since 1.0.0
 * @throws {never}
 */
export const graphFor = (
  latest: Graph | null,
  planned: { readonly graph: string; readonly rules: string },
  obligations: ReadonlyArray<Obligation>,
  inspection: Inspection | null
): Graph | null => {
  if (latest !== null && graphDigest(latest) === planned.graph) return latest
  if (inspection === null) return null
  const replanned = makeGraph(inspection, obligations, planned.rules)
  return graphDigest(replanned) === planned.graph ? replanned : null
}

/**
 * A runner that measures and probes with Smithers build.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const makeBuildRunner = (options: BuildRunnerOptions): RunnerShape => {
  const inspect = options.inspect ??
    ((checkout: string) => inspectCheckout(checkout, options.platform, options.hostTools))
  const bundleFor = (state: State, graph: Graph, key: string) =>
    Effect.mapError(
      materializeBundle(graph, { hostStateDir: options.hostStateDir, tenant: state.tenant, repo: state.repo }),
      () => new RunnerError({ reason: "unavailable", key })
    )
  const measure: RunnerShape["measure"] = (key, demand) =>
    Effect.gen(function*() {
      const state = yield* options.state()
      const entry = state.spine.find((candidate) => subjectDigest(subjectAt(state, candidate)) === demand.subject)
      if (entry === undefined) return yield* new RunnerError({ reason: "lost", key })
      const checkout = yield* options.checkoutOf(entry.oid)
      const inspection = yield* inspect(checkout)
      // The bundle lowers the graph the subject was planned over, never a newer one it would not run.
      const graph = graphFor(state.graph, entry.subject, entry.obligations, inspection)
      if (graph === null) return yield* new RunnerError({ reason: "lost", key })
      const bundle = yield* bundleFor(state, graph, key)
      const observed = inputsOf(inspection)
      const evidence = yield* Effect.mapError(
        runSynthesized(options.engine, {
          checkout,
          bundle,
          targets: demand.units.map((unit) => `//:${unit}`),
          cache: !demand.fresh,
          environment: options.environment,
          quarantine: options.quarantine
        }),
        () => new RunnerError({ reason: "unavailable", key })
      )
      yield* options.record(lookupRecords(evidence, {
        lineage: state.lineage,
        epoch: state.epoch,
        oid: entry.oid,
        decisionId: entry.decision,
        obligationOf: (unit) => entry.obligations.find((obligation) => obligation.units.includes(unit))?.id ?? unit
      }))
      const proof = proofOf(evidence, {
        subject: subjectAt(state, entry),
        units: entry.units,
        required: requiredOf(entry.obligations).map((obligation) => obligation.id),
        issuer: options.issuer,
        issuedSeq: state.seq,
        fresh: demand.fresh,
        observed,
        proofs: state.proofs.filter((proof) => !state.revoked.includes(proof.id)),
        signer: options.signer
      })
      return answer(key, demand.subject, options.issuer, proof)
    }).pipe(Effect.scoped)

  const infra = (key: string, bracket: string) =>
    answer(key, bracket, options.issuer, { outcome: "infra" as const, fingerprint: null })

  const probe: RunnerShape["probe"] = (key, demand) =>
    Effect.gen(function*() {
      const plan = demand.counterfactual
      // A counterfactual tree (the tip without the suspect, the suspect alone on the anchor) is never answered by
      // running a spine commit as-is: without a builder, or when the tree cannot be built, the probe blames nobody.
      if (plan !== undefined && options.counterfactual === undefined) return infra(key, demand.bracket)
      const built = plan === undefined
        ? yield* Effect.result(options.checkoutOf(demand.oid))
        : yield* Effect.result(options.counterfactual!(plan.base, plan.apply, plan.revert))
      if (built._tag === "Failure") {
        if (plan === undefined) return yield* built.failure
        return infra(key, demand.bracket)
      }
      const checkout = built.success
      const state = yield* options.state()
      const inspection = yield* inspect(checkout)
      // A spine commit runs under the graph it was planned over; a counterfactual tree under the graph planned over
      // that tree from the line's obligations. A tree no graph can be planned for blames nobody.
      const entry = plan === undefined ? state.spine.find((candidate) => candidate.oid === demand.oid) : undefined
      const graph = entry !== undefined
        ? graphFor(state.graph, entry.subject, entry.obligations, inspection)
        : inspection === null
        ? state.graph
        : makeGraph(inspection, freeze(inspection, state.obligations), state.rules)
      if (graph === null) return infra(key, demand.bracket)
      const bundle = yield* bundleFor(state, graph, key)
      const ran = yield* Effect.result(runSynthesized(options.engine, {
        checkout,
        bundle,
        targets: graph.units.map((unit) => `//:${unit.id}`),
        cache: false,
        environment: options.environment,
        quarantine: options.quarantine
      }))
      // A run that produced no evidence is an infrastructure outcome: it blames nobody.
      const reply = ran._tag === "Failure"
        ? { outcome: "infra" as const, fingerprint: null }
        : ran.success.ok
        ? { outcome: "pass" as const, fingerprint: null }
        : {
          outcome: "fail" as const,
          fingerprint: failureFingerprint(
            ran.success.targets.filter((target) => target.status === "failed").map((target) =>
              target.label.slice(target.label.lastIndexOf(":") + 1)
            )
          )
        }
      return answer(key, demand.bracket, options.issuer, reply)
    }).pipe(Effect.scoped)

  return { measure, probe }
}
