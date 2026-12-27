/**
 * Which engine node a retry of a settled module run starts from. Ported from
 * the release-support flow's `retryStep`.
 *
 * @since 1.0.0
 */

import type * as ControlExecutor from "@smthrs/control/ControlExecutor"
import type * as RunInspection from "@smthrs/engine-store/RunInspection"
import { writeRecovery } from "@smthrs/engine-store/RunState"

const isInterrupted = (candidate: RunInspection.Step): boolean =>
  candidate.kind === "ActionCall" && candidate.status === "running" && candidate.settledAtMs === null

/**
 * The node a retry of `inspection`'s run starts from: the action step `step`
 * names by action name or node id, or the step the run failed at when `step`
 * is absent. Only action steps that ran are candidates, because a step that
 * never ran has no record to retry from. A refusal names what to pass instead.
 *
 * @category constructors
 * @since 1.0.0
 */
export const select = (
  runId: string,
  inspection: RunInspection.Inspection,
  step: string | undefined
): ControlExecutor.RetryStep => {
  const ran = inspection.steps.filter((candidate) =>
    candidate.kind === "ActionCall" && candidate.action !== null && candidate.attempts.length > 0
  )
  const refused = (reason: string): ControlExecutor.RetryStep => ({ _tag: "Refused", reason: `run ${runId} ${reason}` })
  if (step === undefined) {
    // The run's own failed step, never `failure.nodeId`: that can name a node
    // of a child execution, which this run's record cannot retry from.
    const failures = ran.filter((candidate) => candidate.status === "failed")
    const failed = failures[failures.length - 1]?.nodeId
    return failed === undefined
      ? refused("has no failed step; name the step to retry from")
      : { _tag: "Step", nodeId: failed }
  }
  // A scheduled call can lose its settlement on cancellation. Never silently
  // substitute a completed sibling with the same action name.
  const interrupted = inspection.steps.find((candidate) =>
    isInterrupted(candidate) && candidate.action !== null &&
    (candidate.nodeId === step || candidate.action === step)
  )
  if (interrupted !== undefined) {
    return refused(
      `scheduled ${interrupted.action} (${interrupted.nodeId}) but recorded no finished attempt. ` +
        "It cannot be a retry point. Retrying from an earlier step can repeat completed work."
    )
  }
  const named = ran.filter((candidate) => candidate.nodeId === step || candidate.action === step)
  if (named.length === 1) return { _tag: "Step", nodeId: named[0]!.nodeId }
  return named.length === 0
    ? refused(`ran no step ${step}; its steps are ${[...new Set(ran.map((candidate) => candidate.action))].join(", ")}`)
    : refused(`ran ${step} ${named.length} times; name one node: ${named.map((c) => c.nodeId).join(", ")}`)
}

/**
 * A valid retry point can still replay an interrupted sibling. Preserve
 * selection diagnostics, then check the whole run before dispatching it.
 *
 * @category constructors
 * @since 1.0.0
 */
export const selectForExecution = (
  runId: string,
  inspection: RunInspection.Inspection,
  step: string | undefined
): ControlExecutor.RetryStep => {
  // Once resume refuses an unkeyed write the step can look settled. A new
  // run would give it a fresh identity, bypassing that refusal.
  const recovery = writeRecovery(inspection.run.failure?.tag)
  if (recovery !== undefined) {
    return { _tag: "Refused", reason: `run ${runId} cannot retry. ${recovery.message} ${recovery.next}` }
  }
  const selected = select(runId, inspection, step)
  if (selected._tag === "Refused") return selected
  // The retry seed keeps only attempts finished before the selected step.
  // An interrupted action may already have written to an external system.
  const interrupted = inspection.steps.find(isInterrupted)
  if (interrupted === undefined) return selected
  const label = interrupted.action === null ? interrupted.nodeId : `${interrupted.action} (${interrupted.nodeId})`
  return {
    _tag: "Refused",
    reason: `run ${runId} scheduled ${label} but recorded no finished attempt. Retrying could repeat completed work. ` +
      "Check the journal and external effects before starting a new run."
  }
}
