/**
 * Turns the reports of one execution into attested `ExecutionEvidence`: one
 * evidence row per settled target (with each attempt it took) and one
 * structured `CacheLookupEmission` per lookup, including ordinary expected hits and misses, with the free-text
 * `notReused` and `notStored` diagnostics bridged into typed causes and
 * stable fingerprints.
 *
 * @since 1.0.0
 */

import * as ExecutionEvidence from "@smthrs/targets/ExecutionEvidence"
import * as Data from "effect/Data"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as Executor from "../Executor.ts"
import { digestOf } from "./ExecutionTap.ts"

/**
 * The fingerprint of one cause: the digest of its kind and its diagnostic,
 * trimmed, with whitespace collapsed and long hex runs (keys, digests)
 * erased, so the same cause on another commit groups with this one.
 *
 * @category fingerprints
 * @since 1.0.0
 */
export const causeFingerprint = (kind: string, detail?: string | undefined): string =>
  digestOf({
    kind,
    detail: detail === undefined ? null : detail.trim().replace(/\s+/g, " ").replace(/\b[0-9a-f]{16,}\b/g, "#")
  })

/** A reason naming inputs that changed, as `RerunReason` words it. */
const changedInputs = /\b(?:changed|added|removed)(?:;|$)/

/**
 * The typed cause of one report's lookup.
 *
 * A hit that its target then refused to reuse (its outputs failed
 * verification) is `not_reused`: the lookup read a stored result and the run
 * did not use it.
 *
 * @category classification
 * @since 1.0.0
 */
export const causeOf = (
  lookup: Exclude<Executor.TargetEvidence["lookup"], "none">,
  report: Pick<Executor.TargetReport, "status" | "notReused">
): { readonly kind: ExecutionEvidence.CacheLookupCauseKind; readonly reason?: string | undefined } => {
  switch (lookup) {
    case "hit":
      return report.status === "hit"
        ? { kind: "expected_hit" }
        : { kind: "not_reused", reason: report.notReused ?? "a stored result was found but not reused" }
    case "bypassed":
      return { kind: "cold_bypass" }
    case "not_cacheable":
      return { kind: "not_cacheable" }
    case "fenced":
      return { kind: "quarantined" }
    case "miss":
      if (report.notReused === undefined) return { kind: "first_run" }
      return { kind: changedInputs.test(report.notReused) ? "inputs_changed" : "not_reused", reason: report.notReused }
  }
}

/**
 * The evidence a report carries, or what a report without any says: the
 * target was never looked up and its plan predicted its own key.
 */
const evidenceOf = (report: Executor.TargetReport): Executor.TargetEvidence =>
  report.evidence ?? { plannedKey: report.key, dependencies: [], lookup: "none" }

/**
 * The key the cache was actually asked under: an observed target's observed
 * key, never the planned preview its report may name.
 */
const keyOf = (report: Executor.TargetReport): string => evidenceOf(report).key ?? report.key

/**
 * The effective inputs of one target: its resolved key, its planned key, its
 * rule, and the resolved key of each target it waits for.
 */
const inputsOf = (report: Executor.TargetReport, keys: ReadonlyMap<string, string>): string => {
  const evidence = evidenceOf(report)
  return digestOf({
    key: keyOf(report),
    plannedKey: evidence.plannedKey,
    rule: report.target,
    dependencies: evidence.dependencies.map((label) => [label, keys.get(label) ?? null])
  })
}

/**
 * Evidence that contradicts itself, which is refused rather than returned.
 *
 * @category errors
 * @since 1.0.0
 */
export class EvidenceContradiction
  extends Data.TaggedError("smithers-build/EvidenceContradiction")<{ readonly message: string }>
{}

const decodeEvidence = Schema.decodeUnknownOption(ExecutionEvidence.ExecutionEvidence)

/**
 * The attested evidence of one execution: {@link make}, decoded. Throws
 * {@link EvidenceContradiction}, naming the contradiction where it can, when
 * the reports do not attest consistent evidence, such as a blank key or a
 * reuse without the output it replayed.
 *
 * @category constructors
 * @since 1.0.0
 */
export const attest = (options: Parameters<typeof make>[0]): ExecutionEvidence.ExecutionEvidence => {
  const recorded = make(options)
  const decoded = Option.getOrUndefined(decodeEvidence(recorded))
  if (decoded !== undefined) return decoded
  const problem = ExecutionEvidence.evidenceProblem(recorded as ExecutionEvidence.ExecutionEvidence)
  throw new EvidenceContradiction({
    message: `The execution's evidence contradicts itself${problem === undefined ? "" : `: ${problem}`}`
  })
}

/**
 * What one execution's reports attest, before decoding against
 * `ExecutionEvidence.ExecutionEvidence`, which refuses any contradiction.
 *
 * @category constructors
 * @since 1.0.0
 */
export const make = (options: {
  readonly session: string
  readonly request: unknown
  readonly cold: boolean
  readonly summary: Pick<Executor.Summary, "verb" | "ok" | "results" | "cacheReads">
  readonly patterns: ReadonlyArray<string>
  readonly receipt: unknown
}): unknown => {
  const { results } = options.summary
  const keys = new Map(results.map((report) => [report.label, keyOf(report)]))
  const targets = results.map((report) => {
    const evidence = evidenceOf(report)
    return {
      label: report.label,
      rule: report.target,
      runStatus: report.status,
      status: ExecutionEvidence.statusOf(report.status),
      fresh: report.status === "ran",
      key: keyOf(report),
      plannedKey: evidence.plannedKey,
      inputs: inputsOf(report, keys),
      outputs: evidence.outputDigest ?? null,
      witness: evidence.witnessDigest ?? null,
      dependencies: evidence.dependencies,
      durationMs: report.durationMs,
      // Each attempt the tap recorded; decoding refuses attempts the settled status contradicts.
      ...("attempts" in evidence ? { attempts: evidence.attempts } : {})
    }
  })
  const lookups = results.flatMap((report) => {
    const evidence = evidenceOf(report)
    if (evidence.lookup === "none") return []
    const cause = causeOf(evidence.lookup, report)
    const outcome = ExecutionEvidence.outcomeOf(cause.kind)
    // A fenced publication stored nothing: it is never reported as stored.
    const publication = report.status !== "ran"
      ? "not_applicable"
      : evidence.publicationFenced === true
      ? "fenced"
      : report.notStored !== undefined
      ? "not_stored"
      : evidence.outputDigest !== undefined
      ? "stored"
      : "not_applicable"
    const unstored = publication === "not_stored" || publication === "fenced"
    const notStoredReason = report.notStored ?? "a quarantine fenced its key"
    return [{
      session: options.session,
      label: report.label,
      rule: report.target,
      source: "strict_bazel",
      keyClass: keyOf(report) === evidence.plannedKey ? "planned" : "resolved_at_run",
      key: keyOf(report),
      plannedKey: evidence.plannedKey,
      inputFingerprint: inputsOf(report, keys),
      expectedReuse: outcome === "hit" || outcome === "miss",
      outcome,
      cause: { kind: cause.kind, fingerprint: causeFingerprint(cause.kind, cause.reason) },
      ...(cause.reason === undefined ? {} : { notReusedReason: cause.reason }),
      publication,
      ...(unstored
        ? {
          notStoredReason,
          notStoredFingerprint: causeFingerprint(publication, notStoredReason)
        }
        : {}),
      witnessDigest: evidence.witnessDigest ?? null
    }]
  }).map((lookup, sequence) => ({ sequence, ...lookup }))
  return {
    version: 1,
    session: options.session,
    request: digestOf(options.request),
    verb: options.summary.verb,
    patterns: options.patterns,
    cold: options.cold,
    ...(options.summary.cacheReads === undefined ? {} : { cacheReads: options.summary.cacheReads }),
    ok: options.summary.ok,
    receipt: digestOf(options.receipt),
    targets,
    lookups
  }
}
