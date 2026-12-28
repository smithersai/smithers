/**
 * One run, as another agent may read it: status, source revision, failed
 * check, changed file names and what a person does next.
 *
 * Every fact comes from the run's own record. A fact the run did not record is
 * `unavailable` with the reason, never a guess. Inputs, outputs, prompts,
 * transcripts and file contents are left out.
 *
 * @since 1.0.0
 */

import * as AgentSession from "@smthrs/agent/AgentSession"
import { Control, type ControlSchema } from "@smthrs/control"
import { type Failure, writeRecovery } from "@smthrs/engine-store/RunState"
import { asNumber, asRecord, asString, clip } from "@smthrs/gateway/Diagnosis"
import * as Redaction from "@smthrs/journal/Redaction"
import { Clock, Effect, Stream } from "effect"
import * as Presentation from "../cli/Presentation.ts"
import * as RunActivity from "../cli/RunActivity.ts"
import * as CliError from "../CliError.ts"
import { terminalSafeLines } from "../internal/Failure.ts"
import * as RunListing from "../internal/RunListing.ts"
import * as RunReads from "./RunReads.ts"

/**
 * A source revision as a run records it: a full jj or git commit id.
 *
 * @category constants
 * @since 1.0.0
 */
export const revisionPattern = /^[0-9a-f]{40}$/

/** Changed file names one handoff lists before it counts the rest. */
const maximumPaths = 50

/** Characters one handoff shows of any recorded text. */
const maximumText = 500

const redacted = (text: string): string => String(Redaction.redactDiagnostic(text))

/**
 * Recorded text as one bounded line, safe to hand on.
 *
 * The order matters. A colour code or an invisible character hides a token
 * from the redaction rules, so both go first. The cut comes last, because half
 * a token no longer looks like one.
 */
const display = (text: string): string =>
  clip(redacted(terminalSafeLines(text)).replace(/\s+/g, " ").trim(), maximumText)

/**
 * A recorded fact, or why there is none.
 *
 * @category models
 * @since 1.0.0
 */
export type Evidence<A> =
  | ({ readonly state: "recorded" } & A)
  | { readonly state: "none" | "unavailable"; readonly reason: string }

/**
 * The run a list names, without anything the run was given or answered.
 *
 * @category models
 * @since 1.0.0
 */
export interface Listed {
  readonly runId: string
  readonly flowId: string
  readonly status: ControlSchema.RunStatus
  readonly waitingReason?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/**
 * What one run hands to the next reader.
 *
 * @category models
 * @since 1.0.0
 */
export interface Handoff extends Listed {
  /** False when the journal lost, compacted or rewound part of this run's evidence. */
  readonly complete: boolean
  /** The source tree the run's plan was read from. */
  readonly revision: Evidence<{ readonly value: string; readonly matchesExpected?: true }>
  readonly failedCheck: Evidence<{
    readonly check: string
    readonly error: string
    readonly message: string
    readonly attempts: number | null
  }>
  /** Files an isolated step copied back to the project, by name only. */
  readonly changedFiles: Evidence<{ readonly paths: ReadonlyArray<string>; readonly omitted: number }>
  readonly nextAction: Evidence<{ readonly actor: "person"; readonly action: string; readonly command: string }>
  /** The command that shows a person the same run. */
  readonly inspect: string
}

/** What one execution's current journal generation recorded. */
interface Execution {
  readonly generation: number
  /** Bundles not yet copied back. */
  readonly proposed: Map<string, ReadonlyArray<unknown>>
  /** The revision each plan named; `undefined` stands for a plan that named no usable one. */
  readonly revisions: Set<string | undefined>
}

interface Facts {
  readonly executions: Map<string, Execution>
  readonly changed: Set<unknown>
  failure: Failure | undefined
  complete: boolean
}

const nothing = (): Facts => ({
  executions: new Map(),
  changed: new Set(),
  failure: undefined,
  complete: true
})

/**
 * The execution an event describes, or undefined when a rewind replaced it.
 *
 * A rewind copies the surviving history again under a new generation and can
 * archive child executions, so nothing read before it still counts.
 */
const admit = (facts: Facts, executionId: string, generation: number): Execution | undefined => {
  const known = facts.executions.get(executionId)
  if (known !== undefined && generation <= known.generation) {
    return generation === known.generation ? known : undefined
  }
  if (generation > 0) {
    facts.executions.forEach((execution) => {
      execution.proposed.clear()
      execution.revisions.clear()
    })
    facts.changed.clear()
    facts.failure = undefined
    facts.complete = false
  }
  const admitted: Execution = { generation, proposed: new Map(), revisions: new Set() }
  facts.executions.set(executionId, admitted)
  return admitted
}

const observe = (facts: Facts, event: ControlSchema.ControlEvent, runId: string): Facts => {
  const gap = event.kind === "control.engine.projection-gap"
  if (!gap && event.kind !== "control.engine.event") return facts
  const envelope = asRecord(event.payload)
  const executionId = asString(envelope.executionId)
  const execution = executionId === undefined
    ? undefined
    : admit(facts, executionId, asNumber(envelope.generation) ?? 0)
  if (gap) facts.complete = false
  if (gap || execution === undefined) return facts
  if (executionId === runId) facts.failure = RunActivity.failureOf([event], runId) ?? facts.failure
  const payload = asRecord(envelope.payload)
  const bundle = JSON.stringify([payload.runId, payload.stepKeyDigest, payload.attempt, payload.bundleIdentity])
  switch (envelope.eventType) {
    case "flows.engine.plan-recorded": {
      const revision = asString(asRecord(payload.graph).sourceRevision)
      execution.revisions.add(revision !== undefined && revisionPattern.test(revision) ? revision : undefined)
      break
    }
    // A captured bundle is a proposal. Only its settled copy-back changed the project.
    case "flows.engine.diff-bundle-captured":
      if (Array.isArray(payload.changedPaths)) execution.proposed.set(bundle, payload.changedPaths)
      break
    case "flows.engine.copy-back-settled":
      execution.proposed.get(bundle)?.forEach((path) => facts.changed.add(path))
      execution.proposed.delete(bundle)
      break
  }
  return facts
}

/** An agent chose these names: show only plain project-relative ones. */
const isProjectPath = (path: unknown): path is string =>
  typeof path === "string" && path.length <= 300 && !/[\\\p{Cc}\p{Cf}]/u.test(path) &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..")

/**
 * Whether the run itself recorded a plan, rather than only work it started.
 *
 * A module run's root is a wrapper that records no plan. Its flow runs in one
 * child, whose id derives from the run's, so that child's plan is the run's.
 */
const plannedItself = (run: ControlSchema.RunSummary, facts: Facts): boolean =>
  [
    run.runId,
    ...(run.executionDigest === undefined ? [] : [AgentSession.moduleExecutionId(run.runId, run.executionDigest)])
  ].some((id) => (facts.executions.get(id)?.revisions.size ?? 0) > 0)

/** The one revision every plan of the run named, or why there is none. */
const recordedRevision = (run: ControlSchema.RunSummary, facts: Facts): Handoff["revision"] => {
  const named = new Set([...facts.executions.values()].flatMap((execution) => [...execution.revisions]))
  const unnamed = named.delete(undefined)
  const [value] = named
  const unavailable = (reason: string) => ({ state: "unavailable", reason }) as const
  if (value === undefined) return unavailable("The run recorded no source revision.")
  if (named.size > 1) {
    return unavailable(`The run recorded ${named.size} source revisions, so no single one describes it.`)
  }
  if (unnamed) return unavailable("A plan in the run recorded no source revision, so no single one describes it.")
  if (!plannedItself(run, facts)) {
    return unavailable("Only child executions recorded a source revision, so none describes the run itself.")
  }
  return { state: "recorded", value }
}

const revisionOf = (
  run: ControlSchema.RunSummary,
  facts: Facts,
  expected: string | undefined
): Effect.Effect<Handoff["revision"], CliError.Refused> => {
  const revision = recordedRevision(run, facts)
  if (expected === undefined) return Effect.succeed(revision)
  const refuse = (code: string, message: string) => Effect.fail(new CliError.Refused({ fault: "user", code, message }))
  const unmatched = (reason: string) =>
    refuse("revision_unavailable", `Run ${run.runId} cannot be matched to ${expected}. ${reason}`)
  if (revision.state !== "recorded") return unmatched(revision.reason)
  if (revision.value !== expected) {
    return refuse(
      "stale_revision",
      `Run ${run.runId} is stale: it recorded revision ${revision.value}, not ${expected}.`
    )
  }
  // The lost part may hold a plan that named another revision.
  if (!facts.complete) return unmatched("Part of the run's record is missing.")
  return Effect.succeed({ ...revision, matchesExpected: true })
}

const failedCheckOf = (run: ControlSchema.RunSummary, failure: Failure | undefined): Handoff["failedCheck"] => {
  if (run.status !== "failed") return { state: "none", reason: `The run is ${run.status}, not failed.` }
  if (failure === undefined) return { state: "unavailable", reason: "The run failed and recorded no failure details." }
  return {
    state: "recorded",
    check: display(failure.action ?? failure.nodeId ?? run.flowId),
    error: display(failure.tag),
    message: display(failure.message),
    attempts: failure.attempts
  }
}

const changedFilesOf = (changed: ReadonlySet<unknown>): Handoff["changedFiles"] => {
  if (changed.size === 0) {
    return {
      state: "unavailable",
      reason: "The run recorded no files copied back. Edits made directly in the checkout are not recorded."
    }
  }
  // `isProjectPath` already bounds a name and refuses controls, so its spaces stay exact.
  const paths = [...changed].filter(isProjectPath).sort().slice(0, maximumPaths).map(redacted)
  return { state: "recorded", paths, omitted: changed.size - paths.length }
}

/** The step the CLI already names for this state, worded for the person who takes it. */
const nextActionOf = (
  run: ControlSchema.RunSummary,
  failure: Failure | undefined,
  recovery: { readonly next: string } | undefined,
  inspect: string
): Handoff["nextAction"] => {
  const person = (action: string, command: string) => ({ state: "recorded", actor: "person", action, command }) as const
  if (recovery !== undefined) return person(recovery.next, inspect)
  if (run.status === "waiting-approval") {
    return person("Review the pending approval and decide it.", "smthrs approvals list")
  }
  if (run.status === "parked" && run.waitingReason === "released") {
    return person("Restart the released executions.", `smthrs runs resume ${Presentation.quote(run.runId)}`)
  }
  if (run.status === "failed") {
    return failure === undefined
      ? person("Check the journal and confirm external writes before starting another run.", inspect)
      : person(
        failure.retryable ? "Once the cause clears, start a fresh run." : "Fix the cause, then start a fresh run.",
        `smthrs flow start ${Presentation.quote(display(run.flowId))}`
      )
  }
  return { state: "none", reason: `The run is ${run.status} and waits for no person.` }
}

const listed = (run: ControlSchema.RunSummary): Listed => ({
  // Exact, because the reader passes it back to read this run.
  runId: run.runId,
  flowId: display(run.flowId),
  status: run.status,
  ...(run.waitingReason === undefined ? {} : { waitingReason: display(run.waitingReason) }),
  createdAt: run.createdAt,
  updatedAt: run.updatedAt
})

/**
 * The newest runs, by id, flow and status.
 *
 * @category getters
 * @since 1.0.0
 */
export const recent = (limit: number) =>
  Effect.gen(function*() {
    const control = yield* Control.Control
    const page = yield* control.list(yield* RunListing.request({ sort: "newest" }, { limit }))
    return page._tag === "runs" ? page.items.map(listed) : []
  })

/**
 * Reads one run by its exact id.
 *
 * With `expectedRevision`, a run is refused unless its own plan and every
 * child's named that revision in a complete record, so a caller never reads a
 * result for a tree it does not have.
 *
 * @category getters
 * @since 1.0.0
 */
export const read = (runId: string, expectedRevision?: string) =>
  Effect.gen(function*() {
    const control = yield* Control.Control
    const run = yield* RunReads.existing(control, runId)
    const facts = yield* Stream.runFold(
      control.watch({ runId, follow: false }),
      nothing,
      (state, event) => observe(state, event, runId)
    )
    const revision = yield* revisionOf(run, facts, expectedRevision)
    const failure = run.status === "failed" ? facts.failure : undefined
    const recovery = (yield* RunListing.interruption(run, yield* Clock.currentTimeMillis, true)) ??
      writeRecovery(failure?.tag)
    const inspect = `smthrs runs show ${Presentation.quote(runId)}`
    const handoff: Handoff = {
      ...listed(run),
      complete: facts.complete,
      revision,
      failedCheck: failedCheckOf(run, failure),
      changedFiles: changedFilesOf(facts.changed),
      nextAction: nextActionOf(run, failure, recovery, inspect),
      inspect
    }
    return handoff
  })
