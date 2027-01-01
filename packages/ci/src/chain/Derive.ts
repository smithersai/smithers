/**
 * The pure resumable reducer of Layer 1.
 *
 * `derive(s, c)` folds one accepted integrated commit: it asks for an
 * inspection of the isolated tree, freezes `Q(C)` and the graph, asks for an
 * analysis, scores every unit once and returns the next state with one
 * decision. `resume` continues a frame with a reply; `reduce` applies every
 * other event (measurements, probes, late truth, cache lookups, leases,
 * replacements, invalidations, divergence and injected generations). None of
 * them reads a clock, a policy setting or the host: identical states and
 * replies give bit-identical results.
 *
 * @since 1.0.0
 */

import { fixEvaluated, recordLookup, recurrenceJudged, silenceRevoked, toolsOf } from "./CacheTriage.ts"
import { decide, install, learn, revokeLabels } from "./Classifier.ts"
import { boundaryAfter, decodeCommit, mergeEnrichment, spineIndex, successionRefusal } from "./Commit.ts"
import { keyOf, refOf, rejectReply } from "./Evidence.ts"
import { armAssumptions, graphDigest, makeGraph, widen } from "./Graph.ts"
import { advanceUnsafe, currentFor, promote, requestMismatch, revoke, revokedOids, schedule } from "./Heads.ts"
import { canonicalDigest, compareText } from "./Math.ts"
import type { Commit } from "./ModelCore.ts"
import { decodeStrict } from "./ModelCore.ts"
import type {
  Analysis as AnalysisType,
  Answer,
  Done,
  Evidence,
  Frame,
  Need,
  Refusal,
  Transition
} from "./ModelEvents.ts"
import { Analysis, CoreEvent, Inspection } from "./ModelEvents.ts"
import { Proof } from "./ModelProof.ts"
import type { SigningKey, Subject } from "./ModelProof.ts"
import type { Incident, PlannedUnit, State } from "./ModelState.ts"
import { appendSpine, frameDigest, stateDigest } from "./ModelState.ts"
import { freeze, needsOf, plannedUnitIds } from "./Obligations.ts"
import { denials } from "./Proof.ts"
import type { Step } from "./Reconcile.ts"
import {
  block as blockIncident,
  close,
  failureFingerprint,
  hold,
  lease,
  mustHold,
  noteArrival,
  observeProbe,
  observeReplace,
  open,
  replaced,
  replaceKey,
  reverifying
} from "./Reconcile.ts"

const decodeInspection = decodeStrict(Inspection)
const decodeAnalysis = decodeStrict(Analysis)
const decodeProof = decodeStrict(Proof)
const decodeEvent = decodeStrict(CoreEvent)

const refuse = (state: State, reason: string): Refusal => ({ tag: "refused", reason, unchanged: stateDigest(state) })

const inspectKey = (state: State, commit: Commit): string =>
  keyOf(state, commit.oid, commit.tree, state.rules, "inspect", 0)

const analyzeKey = (state: State, commit: Commit, graph: string): string =>
  keyOf(state, commit.oid, graph, toolsOf(state), "analyze", 0)

/**
 * Begin folding one accepted integrated commit.
 *
 * @category reducer
 * @since 1.0.0
 * @throws {never}
 */
export const derive = (state: State, input: unknown): Need | Done | Refusal => {
  const decoded = decodeCommit(input)
  if (!decoded.ok) return refuse(state, "invalid_commit")
  const commit = decoded.value
  if (mustHold(state)) {
    return {
      tag: "done",
      state: hold(state, commit),
      verdict: {
        stepId: canonicalDigest(["held", state.lineage, commit.oid]),
        oid: commit.oid,
        decision: refOf(null),
        readiness: "blocked",
        needs: ["held"]
      },
      decision: null
    }
  }
  const refusal = successionRefusal(state, commit)
  if (refusal !== null) return refuse(state, refusal)
  return {
    tag: "need",
    key: inspectKey(state, commit),
    demand: { kind: "inspect", tree: commit.tree, rules: state.rules },
    resume: { before: frameDigest(state), commit, phase: "inspect", replies: [] }
  }
}

const inspected = (state: State, commit: Commit, reply: Answer) => {
  const rejected = rejectReply(
    state,
    { key: inspectKey(state, commit), subject: commit.tree, capability: "inspect" },
    reply
  )
  if (rejected !== null) return { ok: false as const, reason: rejected }
  const decoded = decodeInspection(reply.payload)
  if (!decoded.ok) return { ok: false as const, reason: "invalid_reply" }
  const obligations = freeze(decoded.value, state.obligations)
  const graph = makeGraph(decoded.value, obligations, state.rules)
  return { ok: true as const, inspection: decoded.value, obligations, graph, digest: graphDigest(graph) }
}

const finish = (
  state: State,
  commit: Commit,
  parts: Extract<ReturnType<typeof inspected>, { readonly ok: true }>,
  analysis: AnalysisType
): Done => {
  const { digest, graph, inspection, obligations } = parts
  const seq = state.seq + 1
  const stepId = canonicalDigest(["step", state.lineage, seq, commit.oid])
  const assumptions = armAssumptions(graph, analysis.assumptions)
  const enrichment = mergeEnrichment(state.enrichment, commit.enrichment)
  const { classifier, decision } = decide({
    classifier: state.classifier,
    enrichment,
    commit,
    analysis,
    units: graph.units.map((unit) => unit.id),
    stepId,
    epoch: state.epoch,
    graph: digest,
    assumptions: assumptions.map((assumption) => assumption.id)
  })
  const byId = new Map(graph.units.map((unit) => [unit.id, unit]))
  const planned = plannedUnitIds(obligations)
  const units: ReadonlyArray<PlannedUnit> = planned.flatMap((id) => {
    const unit = byId.get(id)
    return unit === undefined ? [] : [{ id, inputs: unit.inputs, outputs: unit.outputs }]
  })
  const subject: Subject = {
    lineage: state.lineage,
    epoch: state.epoch,
    oid: commit.oid,
    tree: commit.tree,
    parents: [...commit.parents],
    obligations: canonicalDigest(obligations),
    graph: digest,
    plan: canonicalDigest(planned),
    inputs: canonicalDigest(units.map((unit) => [unit.id, unit.inputs])),
    tools: toolsOf(state),
    platform: inspection.platform,
    env: inspection.env,
    rules: state.rules,
    trust: state.trust
  }
  const accepted: State = noteArrival(advanceUnsafe({
    ...state,
    seq,
    order: commit.order,
    cursor: commit.oid,
    boundary: boundaryAfter(state, commit),
    // Deriving a held arrival disposes of it in the same state, so a drain interrupted mid-way keeps the rest.
    held: state.held.filter((held) => held.oid !== commit.oid),
    chain: canonicalDigest([state.chain, commit.oid, decision.id]),
    spine: appendSpine(state.spine, {
      oid: commit.oid,
      tree: commit.tree,
      parents: [...commit.parents],
      order: commit.order,
      seq,
      subject,
      obligations,
      units,
      decision: decision.id
    }),
    graph,
    obligations,
    assumptions,
    classifier,
    enrichment
  }, commit.oid))
  const needs = needsOf(obligations)
  return {
    tag: "done",
    state: accepted,
    verdict: {
      stepId,
      oid: commit.oid,
      decision: refOf(decision),
      readiness: needs.length > 0 ? "blocked" : decision.abstain !== null ? "conservative" : "ranked",
      needs: needs.length > 0 ? needs : decision.abstain !== null ? [`abstain:${decision.abstain}`] : []
    },
    decision
  }
}

/**
 * Continue a frame with the reply to its demand.
 *
 * @category reducer
 * @since 1.0.0
 * @throws {never}
 */
export const resume = (state: State, frame: Frame, reply: Answer): Need | Done | Refusal => {
  if (frame.before !== frameDigest(state)) return refuse(state, "stale_frame")
  const commit = frame.commit
  if (frame.phase === "inspect") {
    const parts = inspected(state, commit, reply)
    if (!parts.ok) return refuse(state, parts.reason)
    return {
      tag: "need",
      key: analyzeKey(state, commit, parts.digest),
      demand: { kind: "analyze", graph: parts.digest, tools: toolsOf(state) },
      resume: { ...frame, phase: "analyze", replies: [reply] }
    }
  }
  const first = frame.replies[0]
  const parts = first === undefined ? { ok: false as const, reason: "corrupt_frame" } : inspected(state, commit, first)
  if (!parts.ok) return refuse(state, "corrupt_frame")
  const rejected = rejectReply(
    state,
    { key: analyzeKey(state, commit, parts.digest), subject: parts.digest, capability: "analyze" },
    reply
  )
  if (rejected !== null) return refuse(state, rejected)
  const decoded = decodeAnalysis(reply.payload)
  if (!decoded.ok) return refuse(state, "invalid_reply")
  return finish(state, commit, parts, decoded.value)
}

const transition = (step: Step): Transition => ({
  state: step.state,
  requests: [...step.requests],
  facts: [...step.facts]
})

const measured = (state: State, reply: Answer, keyring: ReadonlyArray<SigningKey>): Step => {
  const verifying = state.verifying!
  const rejected = rejectReply(
    state,
    { key: verifying.key, subject: verifying.subject, capability: "measure" },
    reply
  )
  if (rejected !== null) return { state, requests: [], facts: [`stale_reply:${rejected}`] }
  const decoded = decodeProof(reply.payload)
  if (!decoded.ok) return { state, requests: [], facts: ["invalid_reply:measure"] }
  const proof = decoded.value
  const cleared: State = { ...state, verifying: null }
  // The payload must answer exactly the outstanding request before it may promote, open an incident or teach.
  const mismatch = requestMismatch(state, verifying, proof).map((field) => `denied:request_mismatch:${field}`)
  const repair = state.incident !== null && reverifying(state.incident) ? state.incident : null
  if (mismatch.length > 0) {
    return repair === null ? { state: cleared, requests: [], facts: mismatch } : unrepaired(cleared, repair, mismatch)
  }
  if (repair !== null) return reverified(cleared, repair, proof, keyring)
  const promoted = promote(cleared, proof, keyring)
  if (promoted.refused.length === 0) {
    const next = schedule(promoted.state)
    return { state: next.state, requests: next.requests, facts: [`promoted:${proof.subject.oid}`] }
  }
  const current = currentFor(cleared, proof.subject.oid, keyring)
  const attested = current !== null &&
    !denials(proof, current).some((denial) =>
      denial.condition === "issuer_authenticated" || denial.condition === "subject_matches" ||
      denial.condition === "content_addressed"
    )
  const red = [...proof.rows].filter((row) => row.status === "failed").sort((a, b) => compareText(a.unit, b.unit))
  const denied = promoted.refused.map((reason) => `denied:${reason}`)
  if (!attested || red.length === 0) return { state: cleared, requests: [], facts: denied }
  // The attested failure of the run when the rows carry it, else the fingerprint of its failing units.
  const fingerprint = red[0]!.failure ?? failureFingerprint(red.map((row) => row.unit))
  const opened = open(cleared, "failure", cleared.safeHead?.oid ?? null, proof.subject.oid, fingerprint)
  return { ...opened, facts: [...denied, ...opened.facts] }
}

const unrepaired = (state: State, incident: Incident, facts: ReadonlyArray<string>): Step => ({
  state: { ...state, incident: { ...incident, phase: "conflict", outcome: "conflict" } },
  requests: [],
  facts: [...facts, "conflict:reverify"]
})

// The fresh re-verification of a same-oid repair: only a complete, reuse-free proof of the captured commit closes
// the incident and moves the safe head; anything else halts it visibly as a conflict.
const reverified = (
  state: State,
  incident: Incident,
  proof: Proof,
  keyring: ReadonlyArray<SigningKey>
): Step => {
  const repaired = close(state, incident, "repaired_same_oid")
  const promoted = proof.fresh ? promote(repaired, proof, keyring) : { state: repaired, refused: ["fresh_required"] }
  if (promoted.refused.length > 0) {
    return unrepaired(state, incident, promoted.refused.map((reason) => `denied:${reason}`))
  }
  const next = schedule(promoted.state)
  return {
    state: next.state,
    requests: next.requests,
    facts: [`repaired_same_oid:${incident.captured}`, `promoted:${proof.subject.oid}`]
  }
}

const observed = (state: State, reply: Answer, keyring: ReadonlyArray<SigningKey>): Step => {
  if (state.verifying !== null && reply.key === state.verifying.key) return measured(state, reply, keyring)
  if (state.incident?.awaiting?.key === reply.key) return observeProbe(state, reply)
  if (replaceKey(state) === reply.key) return observeReplace(state, reply)
  return { state, requests: [], facts: ["stale_reply:unknown_key"] }
}

const invalidated = (state: State, evidence: Evidence): Step => {
  const facts: Array<string> = []
  let next = state
  const known = evidence.assumption !== null &&
    next.assumptions.some((assumption) => assumption.id === evidence.assumption)
  if (known) {
    const status = evidence.kind === "static" ? "violated_static" : "violated_runtime"
    next = { ...next, assumptions: widen(next.assumptions, new Set([evidence.assumption]), status) }
    facts.push(`widened:${evidence.assumption}`)
  } else if (evidence.assumption !== null) facts.push(`unknown_assumption:${evidence.assumption}`)
  const revoked = revoke(next, evidence.proof === null ? [] : [evidence.proof], evidence.keys)
  next = {
    ...revoked.state,
    classifier: revokeLabels(revoked.state.classifier, revokedOids(revoked.state, revoked.revoked))
  }
  facts.push(...revoked.revoked.filter((id) => !state.revoked.includes(id)).map((id) => `revoked:${id}`))
  if (evidence.kind !== "trap" || !known || next.unsafeHead === null) {
    return { state: next, requests: [], facts }
  }
  next = { ...next, openTraps: [...new Set([...next.openTraps, evidence.assumption])] }
  const opened = open(next, "guard", next.safeHead?.oid ?? null, next.unsafeHead!, null)
  return { ...opened, facts: [...facts, ...opened.facts] }
}

const diverged = (state: State, event: Extract<CoreEvent, { readonly tag: "Diverged" }>): Step => {
  if (event.trigger !== "audit") {
    return open(state, event.trigger, event.base, event.proposed, null, event.withdrawn ?? [])
  }
  const top = spineIndex(state, event.proposed)
  if (top < 0) return open(state, "audit", event.base, event.proposed, null)
  const base = spineIndex(state, event.base)
  // Cold truth contradicted the proof at `proposed`: every proof at or after it is tainted, and with an independent
  // anchor strictly below it so is every proof above the anchor. Without one (the audited commit is itself the
  // claimed base, the line's root, or the base is unknown) the line fails closed.
  const anchored = base >= 0 && base < top
  const floor = anchored ? base : top - 1
  const roots = state.proofs.filter((proof) => spineIndex(state, proof.oid) > floor).map((proof) => proof.id)
  const revoked = revoke(state, roots, [])
  const labels = revokedOids(revoked.state, revoked.revoked)
  const relabeled: State = {
    ...revoked.state,
    classifier: revokeLabels(revoked.state.classifier, new Set([...labels, event.proposed]))
  }
  const opened = anchored
    ? open(relabeled, "audit", event.base, event.proposed, null)
    : blockIncident(relabeled, "audit", event.proposed)
  const facts = revoked.revoked.filter((id) => !state.revoked.includes(id)).map((id) => `revoked:${id}`)
  return { ...opened, facts: [...facts, ...opened.facts] }
}

/**
 * Apply one core event. `keyring` holds the host's proof signing keys: on a line with a signing policy, a measured
 * proof promotes only when its signature verifies under them.
 *
 * @category reducer
 * @since 1.0.0
 * @throws {never}
 */
export const reduce = (state: State, input: unknown, keyring: ReadonlyArray<SigningKey> = []): Transition => {
  const decoded = decodeEvent(input)
  if (!decoded.ok) return { state, requests: [], facts: ["invalid_event"] }
  const event = decoded.value
  switch (event.tag) {
    case "Observed":
      return transition(observed(state, event.reply, keyring))
    case "Verified": {
      const entry = state.spine.find((candidate) => candidate.oid === event.record.oid)
      if (entry === undefined) return { state, requests: [], facts: ["stale_record"] }
      const classifier = learn(state.classifier, event.record, entry.order)
      return {
        state: { ...state, classifier },
        requests: [],
        facts: [classifier === state.classifier ? "unlabeled" : `learned:${event.record.decisionId}`]
      }
    }
    case "CacheLookupRecorded":
      return transition(recordLookup(state, event.lookup))
    case "CacheFixEvaluated":
      return transition(fixEvaluated(state, event.caseId, event.reply))
    case "CacheRecurrenceJudged":
      return transition(recurrenceJudged(state, event.fingerprint, event.reply))
    case "CacheSilenceRevoked":
      return transition(silenceRevoked(state, event.silenceId, event.reason))
    case "Invalidated":
      return transition(invalidated(state, event.evidence))
    case "Diverged":
      return transition(diverged(state, event))
    case "Lease":
      return transition(lease(state, event.op, event.lock))
    case "Replaced":
      return transition(replaced(state, event))
    case "Generation": {
      const classifier = install(state.classifier, event.trained)
      return classifier === null
        ? { state, requests: [], facts: ["generation_rejected"] }
        : { state: { ...state, classifier }, requests: [], facts: [`generation:${event.trained.generation.version}`] }
    }
  }
}
