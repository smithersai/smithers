/**
 * One run as a debugger shows it: the stack of runs from the script's root
 * down to the selected one, the selected run's steps with the source line each
 * was called from, attempts, results and the journal. Every value comes from
 * the engine's `RunInspection`; lines come from the saved source snapshot.
 */
import { type Engine, EngineError, type Inspection } from "./Engine.ts"
import * as Source from "./Source.ts"
import type { RunRecord, Store } from "./Store.ts"

export interface AttemptView {
  readonly attempt: number
  readonly state: string
  readonly startedAtMs: number
  readonly finishedAtMs: number | null
  readonly error: string | null
  readonly outcome: string | null
}

export interface StepView {
  readonly nodeId: string
  readonly kind: "action" | "child"
  readonly tag: string
  readonly status: string
  /** The line of the call in the selected flow's body. */
  readonly line: number | null
  /** The line of an action's handler. */
  readonly handlerLine: number | null
  readonly childRunId: string | null
  readonly scheduledAtMs: number
  readonly settledAtMs: number | null
  readonly output: string | null
  readonly attempts: ReadonlyArray<AttemptView>
}

export interface FrameView {
  readonly runId: string
  readonly flow: string
  readonly status: string
  /** The line this run's flow is declared on. */
  readonly line: number | null
  /** The line in the caller's body that started this run; `null` for the root. */
  readonly callLine: number | null
}

export interface EventView {
  readonly seq: number
  readonly type: string
  readonly atMs: number
  readonly text: string
}

export interface RunView {
  readonly runId: string
  readonly rootRunId: string
  readonly scriptId: string
  readonly revision: number
  readonly skill: string | null
  readonly flow: string
  readonly status: string
  readonly createdAtMs: number
  readonly startedAtMs: number | null
  readonly finishedAtMs: number | null
  readonly input: string
  readonly result: string | null
  readonly failure: { readonly code: string; readonly message: string; readonly step: string | null; readonly attempts: number | null } | null
  readonly stack: ReadonlyArray<FrameView>
  readonly steps: ReadonlyArray<StepView>
  readonly source: { readonly text: string; readonly line: number | null; readonly endLine: number | null }
  readonly events: ReadonlyArray<EventView>
}

const parse = (text: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** Child run ids by the node that started them, from the run's own journal. */
const childrenByNode = (view: Inspection): Map<string, string> => {
  const found = new Map<string, string>()
  for (const event of view.journal.events) {
    if (event.eventType !== "flows.engine.node-settled") continue
    const payload = parse(event.payload.text)
    if (typeof payload?.nodeId === "string" && typeof payload.childExecutionId === "string") found.set(payload.nodeId, payload.childExecutionId)
  }
  return found
}

/**
 * The line of a flow's `index`th call of one action or child. The plan names
 * what it calls and not where, so a run is matched to its calls in order. That
 * order says nothing once a body chose between calls or repeated one of
 * several: those steps carry no line rather than a wrong one.
 */
const lineOfCall = (sites: ReadonlyArray<Source.CallSite>, index: number, taken: number, branches: boolean): number | null => {
  if (sites.length === 1) return sites[0]!.line
  if (taken > sites.length || (taken < sites.length && branches)) return null
  return sites[index]?.line ?? null
}

const stepsOf = (view: Inspection, outline: Source.Outline): ReadonlyArray<StepView> => {
  const flow = view.run.flowName
  const settledRun = view.run.status === "completed" || view.run.status === "failed" || view.run.status === "cancelled"
  const settled = childrenByNode(view)
  const claimed = new Set(settled.values())
  // Attempts by identity: a replayed step records a finish with no start, so counts alone go wrong.
  const open = new Set<string>()
  for (const event of view.journal.events) {
    if (event.eventType !== "flows.engine.attempt-started" && event.eventType !== "flows.engine.attempt-finished") continue
    const payload = parse(event.payload.text)
    const key = `${String(payload?.stepKeyDigest)}#${String(payload?.attempt)}`
    if (event.eventType === "flows.engine.attempt-started") open.add(key)
    else open.delete(key)
  }
  let inFlight = open.size
  const branches = outline.declarations.some((entry) => entry.kind === "flow" && entry.tag === flow && entry.branches)
  const called = view.steps.flatMap((step) =>
    step.action === null || step.nodeId === "root" || (step.kind !== "ActionCall" && step.kind !== "FlowCall") ? [] : [{ ...step, action: step.action }]
  )
  const used = new Map<string, number>()
  const steps: Array<StepView> = []
  for (const step of called) {
    const kind = step.kind === "FlowCall" ? "child" : "action"
    const sites = outline.calls.filter((call) => call.within === flow && call.tag === step.action)
    const index = used.get(step.action) ?? 0
    used.set(step.action, index + 1)
    let childRunId: string | null = null
    if (kind === "child") {
      childRunId = settled.get(step.nodeId) ?? null
      if (childRunId === null) {
        // Not settled yet: the journal names the child only at settle, so take the unclaimed child of this flow.
        const open = view.children.find((child) => child.flowName === step.action && !claimed.has(child.runId))
        if (open !== undefined) {
          childRunId = open.runId
          claimed.add(open.runId)
        }
      }
    }
    // The engine schedules a plan's nodes together, so "running" also covers a step still waiting on
    // the one before it. A step is in flight only once it has an attempt or a child run.
    let started = kind === "child" ? childRunId !== null : step.attempts.length > 0
    if (!started && kind === "action" && step.status === "running" && inFlight > 0) {
      // An attempt is listed once it finishes. Until then the journal's started-minus-finished
      // count says how many actions are executing; they are the earliest scheduled ones.
      started = true
      inFlight -= 1
    }
    const status = step.status !== "running" && step.status !== "waiting"
      ? step.status
      : settledRun
      ? (started ? view.run.status : "skipped")
      : started
      ? step.status
      : "pending"
    steps.push({
      nodeId: step.nodeId,
      kind,
      tag: step.action,
      status,
      line: lineOfCall(sites, index, called.filter((entry) => entry.action === step.action).length, branches),
      handlerLine: outline.declarations.find((entry) => entry.tag === step.action)?.handlerLine ?? null,
      childRunId,
      scheduledAtMs: step.scheduledAtMs,
      settledAtMs: step.settledAtMs,
      output: step.output?.text ?? null,
      attempts: step.attempts.map((attempt) => ({
        attempt: attempt.attempt,
        state: attempt.state,
        startedAtMs: attempt.startedAtMs,
        finishedAtMs: attempt.finishedAtMs,
        error: attempt.error,
        outcome: attempt.outcome?.text ?? null
      }))
    })
  }
  return steps.sort((left, right) => (left.line ?? 0) - (right.line ?? 0) || left.scheduledAtMs - right.scheduledAtMs)
}

const eventText = (type: string, text: string): string => {
  const payload = parse(text)
  if (payload === undefined) return text
  if (type === "telemetry.log") return `${String(payload.level ?? "")} ${typeof payload.message === "string" ? payload.message : JSON.stringify(payload.message)}`
  if (type.startsWith("flows.engine.node-")) {
    return [payload.action ?? payload.kind ?? payload.nodeId, payload.outcome, payload.attempt === undefined ? undefined : `attempt ${String(payload.attempt)}`]
      .filter((part) => part !== undefined).join(" ")
  }
  if (type.startsWith("flows.engine.attempt-")) return [`attempt ${String(payload.attempt)}`, payload.state].filter((part) => part !== undefined).join(" ")
  if (type === "flows.engine.run-decision") return String(payload.decision ?? "")
  if (type === "flows.time-travel.effect-boundary") {
    const effect = payload.effect as { readonly output?: { readonly flowName?: unknown } } | undefined
    return `child ${String(effect?.output?.flowName ?? "")}`
  }
  return ""
}

export interface Trace {
  /** The record of the root run a run belongs to, found by walking parents. */
  readonly rootOf: (runId: string) => Promise<{ readonly record: RunRecord; readonly chain: ReadonlyArray<Inspection> } | undefined>
  readonly view: (runId: string) => Promise<RunView | undefined>
}

/** How deep a run may be nested for its stack to be read. */
export const maximumDepth = 128

/** How many journal events a view lists. All that were read place its attempts and children. */
const shownEvents = 500

export const make = (store: Store, engine: Engine): Trace => {
  const rootOf: Trace["rootOf"] = async (runId) => {
    const chain: Array<Inspection> = []
    let current: string | null = runId
    while (current !== null) {
      if (chain.length === maximumDepth) throw new EngineError("stack_too_deep", `Run "${runId}" is nested more than ${maximumDepth} runs deep`)
      const view = await engine.inspect(current)
      if (view === undefined) return undefined
      chain.unshift(view)
      current = view.run.parentRunId
    }
    const record = chain[0] === undefined ? undefined : store.run(chain[0].run.runId)
    return record === undefined ? undefined : { record, chain }
  }
  return {
    rootOf,
    view: async (runId) => {
      const found = await rootOf(runId)
      if (found === undefined) return undefined
      const { record, chain } = found
      const text = store.source(record.scriptId, record.revision) ?? ""
      const outline = Source.outline(text)
      const declared = (flow: string) => outline.declarations.find((entry) => entry.kind === "flow" && entry.tag === flow)
      const stack: Array<FrameView> = chain.map((view, index) => {
        const caller = chain[index - 1]
        const callLine = caller === undefined ? null : stepsOf(caller, outline).find((step) => step.childRunId === view.run.runId)?.line ?? null
        return { runId: view.run.runId, flow: view.run.flowName, status: view.run.status, line: declared(view.run.flowName)?.line ?? null, callLine }
      })
      const selected = chain.at(-1)!
      const run = selected.run
      const declaration = declared(run.flowName)
      return {
        runId: run.runId,
        rootRunId: record.runId,
        scriptId: record.scriptId,
        revision: record.revision,
        skill: record.skill,
        flow: run.flowName,
        status: run.status,
        createdAtMs: run.createdAtMs,
        startedAtMs: run.startedAtMs,
        finishedAtMs: run.finishedAtMs,
        input: run.input.text,
        // The engine also names a suspension or a failure here. Neither is what the script returned.
        result: run.status === "completed" ? run.result?.text ?? null : null,
        failure: run.failure === undefined
          ? null
          : { code: run.failure.tag, message: run.failure.message, step: run.failure.action ?? null, attempts: run.failure.attempts },
        stack,
        steps: stepsOf(selected, outline),
        source: { text, line: declaration?.line ?? null, endLine: declaration?.endLine ?? null },
        events: selected.journal.events.slice(0, shownEvents).map((event) => ({
          seq: event.seq,
          type: event.eventType.replace(/^flows\.(engine|time-travel)\./, ""),
          atMs: event.emittedAtMs,
          text: eventText(event.eventType, event.payload.text)
        }))
      }
    }
  }
}
