/**
 * Headless build sessions for trusted workspaces. Every call re-plans the
 * current tree. A plan is a read-only explanation, never execution authority.
 * @since 1.0.0
 */

import * as Execution from "@smthrs/targets/Execution"
import type * as ExecutionEvidence from "@smthrs/targets/ExecutionEvidence"
import * as Data from "effect/Data"
import { constVoid } from "effect/Function"
import * as Schema from "effect/Schema"
import { randomUUID } from "node:crypto"
import { resolve } from "node:path"
import { type CiFlags, type CiPlan, judgeExecution, receiptOf, runCi, type RuntimeConfig } from "./Cli.ts"
import * as EvidenceLedger from "./internal/EvidenceLedger.ts"
import * as Parts from "./internal/Parts.ts"
import type * as PackageExec from "./PackageExec.ts"
import * as Reporter from "./Reporter.ts"

export { withRequestTiming } from "./internal/Parts.ts"

/**
 * Progress from one headless build request.
 *
 * @category models
 * @since 1.0.0
 */
export type Event =
  | { readonly type: "begin"; readonly run: Reporter.RunStart }
  | { readonly type: "started"; readonly label: string }
  | {
    readonly type: "finished"
    readonly label: string
    readonly status: Execution.TargetStatus
    readonly durationMs: number
  }
  | { readonly type: "summary"; readonly receipt: Execution.Receipt }

/**
 * Targets and options for a fresh plan or execution.
 *
 * @category models
 * @since 1.0.0
 */
export interface Request extends Omit<CiFlags, "plan" | "workspace" | "cache"> {
  readonly targets: ReadonlyArray<string>
  readonly cache?: boolean
  readonly signal?: AbortSignal
  readonly onEvent?: (event: Event) => void
}

/**
 * Portable plan with placement details for remote execution.
 *
 * @category models
 * @since 1.0.0
 */
export type Plan = Execution.Plan & Pick<CiPlan, "remote">

/**
 * A request whose execution is attested.
 *
 * @category models
 * @since 1.0.0
 */
export interface EvidenceRequest extends Request {
  /** Fences every cache read and publication of the execution with a trust-scoped quarantine. */
  readonly quarantine?: PackageExec.ExecuteOptions["quarantine"]
}

/**
 * The portable receipt of an execution and the evidence recorded beside it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Attested {
  readonly receipt: Execution.Receipt
  readonly evidence: ExecutionEvidence.ExecutionEvidence
}

/**
 * One trusted checkout with at most one active request.
 *
 * @category models
 * @since 1.0.0
 */
export interface Session {
  /** Names this session in the evidence it records; unique per session. */
  readonly id: string
  readonly plan: (request: Request) => Promise<Plan>
  readonly run: (request: Request) => Promise<Execution.Receipt>
  /**
   * Executes like {@link Session.run} and records, as each target settles, its
   * full resolved key, effective inputs, output and witness digests, whether
   * it passed fresh or was reused, and one structured cache lookup row per
   * lookup. `cache: false` is a cold execution: it reads no cache entry.
   * Evidence that contradicts itself is refused, never returned.
   */
  readonly runWithEvidence: (request: EvidenceRequest) => Promise<Attested>
  readonly close: () => Promise<void>
}

class BuildRequestRefused
  extends Data.TaggedError("smithers-build/BuildRequestRefused")<{ readonly message: string }>
{}

const quiet: Reporter.Terminal = { isTTY: false, columns: undefined, write: constVoid }

/**
 * Reuse host configuration without sharing mutable request data. A session has
 * one active request. Closing aborts it and waits for the executor's cleanup.
 * @category constructors
 * @since 1.0.0
 */
export const open = ({ workspace, ...host }: RuntimeConfig & { readonly workspace: string }): Session => {
  const root = resolve(workspace)
  const lifetime = new AbortController()
  const environment = { ...(host.environment ?? process.env) }
  const id = randomUUID()
  let active: Promise<void> | undefined
  function invoke(request: Request, mode: "plan"): Promise<Plan>
  function invoke(request: Request, mode: "run"): Promise<Execution.Receipt>
  function invoke(request: EvidenceRequest, mode: "evidence"): Promise<Attested>
  async function invoke(
    request: EvidenceRequest,
    mode: "plan" | "run" | "evidence"
  ): Promise<Plan | Execution.Receipt | Attested> {
    lifetime.signal.throwIfAborted()
    if (active !== undefined) throw new BuildRequestRefused({ message: "Build session already has an active request" })
    const { targets, onEvent, signal, cache = true, quarantine, ...flags } = request
    if (!targets.length) throw new BuildRequestRefused({ message: "Specify at least one build target" })
    const attested = mode === "evidence"
    if (attested && flags.remote !== undefined) {
      throw new BuildRequestRefused({ message: "Evidence is recorded where targets run; --remote results carry none" })
    }
    const plan = mode === "plan"
    const combined = AbortSignal.any([lifetime.signal, ...host.signal ? [host.signal] : [], ...signal ? [signal] : []])
    combined.throwIfAborted()
    const reporter: Reporter.Reporter = {
      ...Reporter.silent(host.stderr ?? quiet),
      begin: (run) => onEvent?.({ type: "begin", run }),
      targetStarted: (label) => onEvent?.({ type: "started", label }),
      targetFinished: ({ label, status, durationMs }) => onEvent?.({ type: "finished", label, status, durationMs })
    }
    const pending = Promise.withResolvers<void>()
    active = pending.promise
    try {
      Parts.commandBegan()
      const outcome = await runCi([...targets], { ...flags, workspace: root, plan, cache }, {
        stdout: quiet,
        stderr: quiet,
        ...host,
        environment: { ...environment },
        signal: combined,
        ...(attested ? { evidence: true } : {}),
        ...(quarantine === undefined ? {} : { quarantine })
      }, reporter)
      combined.throwIfAborted()
      if ("ok" in outcome) {
        const judged = judgeExecution(outcome, request.knownRed)
        const receipt = Schema.decodeUnknownSync(Execution.Receipt)(receiptOf(judged))
        onEvent?.({ type: "summary", receipt })
        if (!attested) return receipt
        const evidence = EvidenceLedger.attest({
          session: id,
          request: { targets, cache, flags, quarantine: quarantine?.scope ?? null },
          cold: !cache,
          summary: judged,
          patterns: targets,
          receipt
        })
        return { receipt, evidence }
      }
      const explanation = Execution.planOfPrinted(outcome)
      return outcome.remote === undefined ? explanation : { ...explanation, remote: outcome.remote }
    } finally {
      reporter.close()
      active = undefined
      pending.resolve()
    }
  }
  return {
    id,
    plan: (request) => Parts.withRequestTiming(() => invoke(request, "plan")),
    run: (request) => Parts.withRequestTiming(() => invoke(request, "run")),
    runWithEvidence: (request) => Parts.withRequestTiming(() => invoke(request, "evidence")),
    close: async () => {
      lifetime.abort()
      await active
    }
  }
}

/**
 * Runs one attested request in a session of its own, then closes it. Each
 * call is an independent probe session, so concurrent probes of the same
 * checkout never share a session, its one active request, or its evidence.
 *
 * @category constructors
 * @since 1.0.0
 */
export const runWithEvidence = async (
  host: RuntimeConfig & { readonly workspace: string },
  request: EvidenceRequest
): Promise<Attested> => {
  const session = open(host)
  try {
    return await session.runWithEvidence(request)
  } finally {
    await session.close()
  }
}
