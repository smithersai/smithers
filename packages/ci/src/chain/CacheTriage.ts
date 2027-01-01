/**
 * Pure three-path cache triage for both layers (`classifier` and `strict_bazel`).
 *
 * 1. A catastrophic signal bypasses every silence rule and removes the
 *    silences covering its target: it quarantines the keys in this line's
 *    trust scope, taints them, revokes every proof resting on them
 *    (transitively) and the labels learned from those commits, and opens a
 *    `cache_catastrophic` reconciliation.
 * 2. An actionable non-catastrophic signal on its first distinct accepted
 *    commit opens one durable case and asks (asynchronously) for a fix, which
 *    is accepted only with structural, perturbed-input and cold-parity
 *    validation and a measured reuse gain.
 * 3. A pattern seen on two or more distinct accepted commits asks for a
 *    judgment, and each further distinct commit replaces an outstanding one
 *    (whose late reply is refused as stale); an `inherent` judgment writes a silence rule scoped by the
 *    target's own dependency closure, toolset, feature set and trust scope.
 *    A matching signal then only counts as passive telemetry and a suppressed
 *    investigation. Retries and probes never add commits, and an unrelated
 *    graph change elsewhere leaves the scope unchanged.
 *
 * Silences only stop duplicate investigation: execution, keys, proofs and
 * reconciliation are never affected by them.
 *
 * @since 1.0.0
 */

import { featureSetDigest, matchesGlob, revokeLabels } from "./Classifier.ts"
import { keyOf, rejectReply } from "./Evidence.ts"
import { closure, obligationScope, scopeDigestOf } from "./Graph.ts"
import { revoke, revokedOids } from "./Heads.ts"
import { canonicalDigest, sortedUnique } from "./Math.ts"
import type {
  CacheImprovementCase,
  CacheLookupRecord,
  CacheSignalEvent,
  CacheSilenceRule,
  CatastrophicCacheEvent,
  NonCatastrophicCacheEvent,
  Recurrence
} from "./ModelCache.ts"
import { CacheSilenceRule as SilenceSchema } from "./ModelCache.ts"
import { decodeStrict } from "./ModelCore.ts"
import type { Answer } from "./ModelEvents.ts"
import { FixReply, JudgeReply } from "./ModelEvents.ts"
import type { State } from "./ModelState.ts"
import type { Step } from "./Reconcile.ts"
import { open } from "./Reconcile.ts"

const decodeFix = decodeStrict(FixReply)
const decodeJudge = decodeStrict(JudgeReply)
const decodeSilence = decodeStrict(SilenceSchema)

const cache = (state: State, next: Partial<State["cache"]>): State => ({ ...state, cache: { ...state.cache, ...next } })

/**
 * The line's trust scope: quarantines and silences never cross it.
 *
 * @category scope
 * @since 1.0.0
 * @throws {never}
 */
export const trustScopeOf = (state: State): string => canonicalDigest(["trust", state.lineage, state.trust])

/**
 * The toolset a subject is planned under: the line's composed toolset with every accepted cache fix applied.
 *
 * @category scope
 * @since 1.0.0
 * @throws {never}
 */
export const toolsOf = (state: State): string =>
  state.cache.fixes.length === 0 ? state.toolset : canonicalDigest(["toolset", state.toolset, state.cache.fixes])

/**
 * The toolset scope of one target: the line's composed toolset with only the accepted cache fixes of targets in its
 * own dependency closure, so accepting a fix for one package never moves an unrelated package's scope.
 *
 * @category scope
 * @since 1.0.0
 * @throws {never}
 */
export const toolsetScopeOf = (state: State, target: string): string => {
  const members = new Set(state.graph === null ? [target] : [target, ...closure(state.graph, target)])
  const fixes = state.cache.fixes.filter((fix) => members.has(fix.target))
  return fixes.length === 0 ? state.toolset : canonicalDigest(["toolset", state.toolset, fixes])
}

/**
 * The obligation scope and the full scope digest of one target on this line.
 *
 * @category scope
 * @since 1.0.0
 * @throws {never}
 */
export const scopeOf = (state: State, target: string): { readonly obligation: string; readonly digest: string } => {
  const obligation = obligationScope(state.graph, target)
  return {
    obligation,
    digest: scopeDigestOf(obligation, toolsetScopeOf(state, target), featureSetDigest(), trustScopeOf(state))
  }
}

/**
 * The identity of a recurring pattern.
 *
 * @category triage
 * @since 1.0.0
 * @throws {never}
 */
export const fingerprintOf = (signal: CacheSignalEvent): string =>
  canonicalDigest(["cache", signal.source, signal.kind, signal.target, signal.causeFingerprint])

/**
 * The id of a durable improvement case.
 *
 * @category triage
 * @since 1.0.0
 * @throws {never}
 */
export const caseIdOf = (state: State, fingerprint: string, scope: string): string =>
  canonicalDigest(["case", state.lineage, fingerprint, scope])

/**
 * The silence rule matching a non-catastrophic signal under its current scope, if any.
 *
 * @category triage
 * @since 1.0.0
 * @throws {never}
 */
export const silenceFor = (state: State, signal: NonCatastrophicCacheEvent): CacheSilenceRule | undefined => {
  const scope = scopeOf(state, signal.target)
  return state.cache.silences.find((rule) =>
    rule.source === signal.source && rule.kind === signal.kind && matchesGlob(rule.targetPattern, signal.target) &&
    rule.causeFingerprint === signal.causeFingerprint && rule.obligationScope === scope.obligation &&
    rule.scopeDigest === scope.digest
  )
}

// Drop a silence with its recurrence and case, so the pattern's next occurrence starts one fresh investigation.
const unsilence = (state: State, rule: CacheSilenceRule): State => {
  const fingerprint = canonicalDigest(["cache", rule.source, rule.kind, rule.targetPattern, rule.causeFingerprint])
  return cache(state, {
    silences: state.cache.silences.filter((candidate) => candidate.id !== rule.id),
    recurrences: state.cache.recurrences.filter((r) =>
      !(r.fingerprint === fingerprint && r.scopeDigest === rule.scopeDigest)
    ),
    cases: state.cache.cases.filter((c) => !(c.fingerprint === fingerprint && c.scopeDigest === rule.scopeDigest))
  })
}

const catastrophic = (state: State, signal: CatastrophicCacheEvent): Step => {
  const keys = sortedUnique(signal.quarantinedKeys)
  const count = state.cache.catastrophic + 1
  // A catastrophe on a target invalidates every silence covering it, whatever its source or kind.
  const stale = state.cache.silences.filter((rule) => matchesGlob(rule.targetPattern, signal.target))
  const unsilenced = stale.reduce((current, rule) => unsilence(current, rule), state)
  const quarantined = cache(unsilenced, {
    catastrophic: count,
    quarantined: sortedUnique([...state.cache.quarantined, ...keys])
  })
  const revoked = revoke(quarantined, [], keys)
  const oids = new Set([signal.oid, ...revokedOids(revoked.state, revoked.revoked)])
  const relabeled = { ...revoked.state, classifier: revokeLabels(revoked.state.classifier, oids) }
  const trustScope = trustScopeOf(state)
  const key = keyOf(state, signal.oid, trustScope, canonicalDigest(keys), "quarantine", count)
  const tip = relabeled.unsafeHead
  const reconcile = tip === null
    ? { state: relabeled, requests: [], facts: ["reconcile_refused:cache_catastrophic:no_tip"] }
    : open(relabeled, "cache_catastrophic", relabeled.safeHead?.oid ?? null, tip, null)
  return {
    state: reconcile.state,
    requests: [{ key, demand: { kind: "quarantineCache", keys, trustScope } }, ...reconcile.requests],
    facts: [
      `catastrophic:${signal.source}:${signal.kind}`,
      ...stale.map((rule) => `unsilenced:${rule.id}:catastrophic`),
      ...revoked.revoked.map((id) => `revoked:${id}`),
      ...reconcile.facts
    ]
  }
}

const nonCatastrophic = (state: State, signal: NonCatastrophicCacheEvent): Step => {
  const passive = cache(state, { passive: state.cache.passive + 1 })
  const silence = silenceFor(state, signal)
  if (silence !== undefined) {
    return {
      state: cache(passive, { suppressedInvestigations: state.cache.suppressedInvestigations + 1 }),
      requests: [],
      facts: [`suppressed:${silence.id}`]
    }
  }
  const scope = scopeOf(state, signal.target)
  const fingerprint = fingerprintOf(signal)
  const accepted = state.spine.some((entry) => entry.oid === signal.oid)
  const index = state.cache.recurrences.findIndex((r) =>
    r.fingerprint === fingerprint && r.scopeDigest === scope.digest
  )
  const prior: Recurrence = index >= 0 ? state.cache.recurrences[index]! : {
    fingerprint,
    source: signal.source,
    kind: signal.kind,
    target: signal.target,
    causeFingerprint: signal.causeFingerprint,
    obligationScope: scope.obligation,
    scopeDigest: scope.digest,
    commits: [],
    judging: false,
    verdict: null
  }
  const fresh = accepted && !prior.commits.includes(signal.oid)
  if (!fresh) return { state: passive, requests: [], facts: ["recurrence_unchanged"] }
  const commits = [...prior.commits, signal.oid]
  // Every new distinct commit of a recurring pattern asks for a judgment over all of them. An outstanding one is
  // replaced: its reply no longer matches the key and is refused as stale, so a delayed or lost judgment can never
  // leave the pattern stuck waiting.
  const judge = commits.length >= 2
  const recurrence = { ...prior, commits, judging: prior.judging || judge }
  const recurrences = index >= 0
    ? passive.cache.recurrences.map((r, i) => i === index ? recurrence : r)
    : [...passive.cache.recurrences, recurrence]
  const counted = cache(passive, { recurrences })
  if (judge) {
    const key = keyOf(state, signal.oid, scope.digest, fingerprint, "recurrence", commits.length)
    return {
      state: counted,
      requests: [{ key, demand: { kind: "judgeBenignRecurrence", fingerprint, commits, scopeDigest: scope.digest } }],
      facts: prior.judging ? [`recurrence:${fingerprint}`, `rejudge:${fingerprint}`] : [`recurrence:${fingerprint}`]
    }
  }
  const caseId = caseIdOf(state, fingerprint, scope.digest)
  if (state.cache.cases.some((c) => c.id === caseId)) {
    return { state: counted, requests: [], facts: ["recurrence_counted"] }
  }
  const opened = cache(counted, {
    cases: [...counted.cache.cases, {
      id: caseId,
      fingerprint,
      source: signal.source,
      kind: signal.kind,
      target: signal.target,
      causeFingerprint: signal.causeFingerprint,
      scopeDigest: scope.digest,
      openedAtOrder: state.spine.find((entry) => entry.oid === signal.oid)!.order,
      openedAtOid: signal.oid,
      status: "open",
      fix: null,
      validation: null
    }]
  })
  const key = keyOf(state, signal.oid, scope.digest, caseId, "fix", 0)
  return {
    state: opened,
    requests: [{
      key,
      demand: { kind: "proposeCacheFix", caseId, signal: canonicalDigest(signal), scopeDigest: scope.digest }
    }],
    facts: [`case:${caseId}`]
  }
}

/**
 * Triage one signal.
 *
 * @category triage
 * @since 1.0.0
 * @throws {never}
 */
export const triage = (state: State, signal: CacheSignalEvent): Step =>
  signal.severity === "catastrophic" ? catastrophic(state, signal) : nonCatastrophic(state, signal)

/**
 * The integrity break a hit reveals against the line's truth: it replayed outputs that no unrevoked proof of the line
 * stored under its key, while another proof stored different outputs under that key. The entry the key names is not
 * what was published, so the key is quarantined; `undefined` when the lookup is consistent or unrelated to any proof.
 *
 * @category ledger
 * @since 1.0.0
 * @throws {never}
 */
export const integrityBreakOf = (state: State, record: CacheLookupRecord): CatastrophicCacheEvent | undefined => {
  const { key, outputs } = record
  if (record.actualOutcome !== "hit" || key === undefined || outputs === undefined || outputs === null) return undefined
  const revoked = new Set(state.revoked)
  const stored = state.proofs
    .filter((proof) => proof.trust === state.trust && !revoked.has(proof.id))
    .flatMap((proof) => proof.proved.filter((row) => row.unit === record.target && row.key === key))
  if (stored.length === 0 || stored.some((row) => row.outputs === outputs)) return undefined
  return {
    severity: "catastrophic",
    kind: "cas_integrity_mismatch",
    source: record.source,
    decisionId: record.decisionId,
    epoch: record.epoch,
    oid: record.oid,
    target: record.target,
    causeFingerprint: canonicalDigest(["cas_integrity_mismatch", record.target, key]),
    quarantinedKeys: [key],
    detail: "the hit replayed outputs its key never stored"
  }
}

/**
 * Append one lookup to the ledger (normal hits and misses included) and triage its signal, if any. A hit that
 * contradicts the outputs the line's proofs stored under its key is triaged as a catastrophic integrity break,
 * whatever signal the lookup carried.
 *
 * @category ledger
 * @since 1.0.0
 * @throws {never}
 */
export const recordLookup = (state: State, record: CacheLookupRecord): Step => {
  if (record.lineage !== state.lineage) return { state, requests: [], facts: ["foreign_lineage"] }
  const id = canonicalDigest(record)
  if (state.cache.ledger.some((entry) => entry.id === id)) return { state, requests: [], facts: ["duplicate_lookup"] }
  const recorded = cache(state, { ledger: [...state.cache.ledger, { id, record }] })
  const signal = record.signal?.severity === "catastrophic"
    ? record.signal
    : integrityBreakOf(state, record) ?? record.signal
  if (signal === undefined) return { state: recorded, requests: [], facts: [`lookup:${record.actualOutcome}`] }
  return triage(recorded, signal)
}

/**
 * Ledger counts by outcome, optionally for one commit.
 *
 * @category ledger
 * @since 1.0.0
 * @throws {never}
 */
export const ledgerSummary = (state: State, oid?: string): Readonly<Record<string, number>> => {
  const counts: Record<string, number> = {}
  for (const { record } of state.cache.ledger) {
    if (oid !== undefined && record.oid !== oid) continue
    counts[record.actualOutcome] = (counts[record.actualOutcome] ?? 0) + 1
  }
  return counts
}

/**
 * Apply an evaluated fix to its case. Only a fix that passed structural, perturbed-input and cold-parity validation
 * with a positive measured reuse gain changes the tools of `S_{t+1}` (`toolsOf`) and its own target's scope.
 *
 * @category improvement
 * @since 1.0.0
 * @throws {never}
 */
export const fixEvaluated = (state: State, caseId: string, reply: Answer): Step => {
  const found = state.cache.cases.find((c) => c.id === caseId && c.status === "open")
  if (found === undefined) return { state, requests: [], facts: ["stale_case"] }
  const key = keyOf(state, found.openedAtOid, found.scopeDigest, caseId, "fix", 0)
  const rejected = rejectReply(state, { key, subject: found.scopeDigest, capability: "proposeCacheFix" }, reply)
  if (rejected !== null) return { state, requests: [], facts: [`stale_reply:${rejected}`] }
  const decoded = decodeFix(reply.payload)
  if (!decoded.ok) return { state, requests: [], facts: ["invalid_reply:fix"] }
  const { fix, validation, verdict } = decoded.value
  const valid = verdict === "proposed" && fix !== null && validation !== null && validation.structural &&
    validation.perturbed && validation.coldParity && validation.reuseGainPpm > 0
  const status: CacheImprovementCase["status"] = verdict === "proposed" ? (valid ? "accepted" : "rejected") : verdict
  const cases = state.cache.cases.map((c) => c.id === caseId ? { ...c, status, fix, validation } : c)
  // An accepted fix changes the tools of `S_{t+1}` and the scope of its own target and dependents, never the line's
  // composed toolset, so unrelated targets keep their recurrences and silences.
  const fixes = valid ? [...state.cache.fixes, { caseId, target: found.target, fix }] : state.cache.fixes
  return {
    state: cache(state, { cases, fixes }),
    requests: [],
    facts: [`case_${status}:${caseId}`]
  }
}

/**
 * Apply a recurrence judgment. Only a validated `inherent` judgment writes a silence; any other answer, including an
 * outage, leaves the investigation pending and visible.
 *
 * @category silencing
 * @since 1.0.0
 * @throws {never}
 */
export const recurrenceJudged = (state: State, fingerprint: string, reply: Answer): Step => {
  const index = state.cache.recurrences.findIndex((r) => r.fingerprint === fingerprint && r.judging)
  if (index < 0) return { state, requests: [], facts: ["stale_judgment"] }
  const recurrence = state.cache.recurrences[index]!
  const last = recurrence.commits[recurrence.commits.length - 1]!
  const key = keyOf(state, last, recurrence.scopeDigest, fingerprint, "recurrence", recurrence.commits.length)
  const rejected = rejectReply(
    state,
    { key, subject: recurrence.scopeDigest, capability: "judgeBenignRecurrence" },
    reply
  )
  if (rejected !== null) return { state, requests: [], facts: [`stale_reply:${rejected}`] }
  const decoded = decodeJudge(reply.payload)
  if (!decoded.ok) return { state, requests: [], facts: ["invalid_reply:recurrence"] }
  const { judgment, modelDigest, rationale } = decoded.value
  const entry = state.spine.find((candidate) => candidate.oid === last)
  const rule = judgment === "inherent" && rationale !== null && modelDigest !== null && entry !== undefined
    ? decodeSilence({
      id: canonicalDigest(["silence", state.lineage, fingerprint, recurrence.scopeDigest]),
      source: recurrence.source,
      allowedSeverity: "non_catastrophic",
      kind: recurrence.kind,
      targetPattern: recurrence.target,
      causeFingerprint: recurrence.causeFingerprint,
      obligationScope: recurrence.obligationScope,
      scopeDigest: recurrence.scopeDigest,
      rationale,
      modelDigest,
      distinctCommitsAtSilence: recurrence.commits.length,
      silencedAtOrder: entry.order,
      silencedAtOid: last
    })
    : { ok: false as const }
  const verdict: Recurrence["verdict"] = rule.ok ? "inherent" : judgment === "inherent" ? "uncertain" : judgment
  const recurrences = state.cache.recurrences.map((r, i) => i === index ? { ...r, judging: false, verdict } : r)
  const silences = rule.ok ? [...state.cache.silences, rule.value] : state.cache.silences
  return {
    state: cache(state, { recurrences, silences }),
    requests: [],
    facts: [rule.ok ? `silenced:${rule.value.id}` : `pending:${fingerprint}:${verdict}`]
  }
}

/**
 * Revoke a silence; the pattern's next occurrence starts one fresh investigation.
 *
 * @category silencing
 * @since 1.0.0
 * @throws {never}
 */
export const silenceRevoked = (state: State, silenceId: string, reason: string): Step => {
  const rule = state.cache.silences.find((candidate) => candidate.id === silenceId)
  if (rule === undefined) return { state, requests: [], facts: ["stale_silence"] }
  return { state: unsilence(state, rule), requests: [], facts: [`unsilenced:${silenceId}:${reason}`] }
}
