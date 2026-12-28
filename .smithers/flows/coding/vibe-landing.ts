/**
 * Deliver the cleaned request. Through the backend: append it to main under
 * the existing landing policy, or, when the repository's declared GitHub
 * policy is `send-upstream`, open its GitHub pull request for a maintainer to
 * merge. Without the backend (`local-landing.ts`): fast-forward main to the
 * one verified candidate commit, or push the candidate and open its GitHub
 * pull request, which GitHub's required checks and branch protection decide.
 */
import { Action, Flow, FlowRuntime, Interpreter, Poll, RetryPolicy } from "@smthrs/flow"
import { Node, type Planned } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import {
  AppendObservation,
  AppendPreparation,
  Delivery,
  GreenPrefixInput,
  GreenPrefixOutcome,
  LandingCandidate,
  LandingIdentity,
  LocalPull,
  PullChecks,
  QueuedAppend
} from "./landing-schema.ts"
import { Landing, requireBackend } from "./landing.ts"
import { NativeCodingError, requestIdFor } from "./native.ts"
import { type Check, CodingError, type Implementation, Receipt } from "./schema.ts"
import { Candidate, Propose } from "./stack.ts"
import { verifySummary } from "./verify-schema.ts"
import { ReadLander } from "./vibe-lander.ts"
import { PublishVibeSource } from "./vibe-publication.ts"
import {
  cleanedTipRefusal,
  VibeCleanup,
  VibeDelivered,
  VibeFastForwarded,
  VibeLanded,
  VibeProposed,
  VibePullRequested,
  VibeSubmitted
} from "./vibe-schema.ts"
import { RunCheck } from "./workflow.ts"

const invalid = (message: string) => new CodingError({ code: "invalid_receipt", message })
/** Existing landing policy runs in Plue's worker; this bound covers full-history inspection. */
const observationIntervalMs = 10_000, observationAttempts = 90
const Unobserved = Schema.Struct({ status: Schema.Literal("unobserved"), reason: Schema.String })
const Observed = Schema.Union([AppendObservation, Unobserved])

/** Only send-upstream repositories hand results to an active mythical stack. */
const ReadStack = Action.make("coding/read-vibe-stack", {
  tier: "sealed",
  idempotencyKey: undefined,
  payload: { cleanup: VibeCleanup },
  success: Schema.Boolean,
  error: CodingError,
  nondeterministic: true
})
// Legacy delivery has no qualified remote reconciliation provider. An unresolved
// crossing must refuse automatic replay; a request ID alone is not a lookup.
const SubmitLane = Action.make("coding/submit-vibe-lane", {
  tier: "irreversible",
  idempotencyKey: undefined,
  payload: { cleanup: VibeCleanup, cleanedSource: PublishVibeSource.successSchema },
  success: VibeSubmitted,
  error: CodingError,
  nondeterministic: true
})
/** Recorded once, so a restart never switches an in-flight request to the other delivery. */
const ReadDelivery = Action.make("coding/read-vibe-delivery", {
  tier: "sealed",
  idempotencyKey: undefined,
  payload: { cleanup: VibeCleanup },
  success: Delivery,
  error: CodingError,
  nondeterministic: true
})
const OpenPull = Action.make("coding/open-vibe-pull", {
  tier: "irreversible",
  idempotencyKey: undefined,
  payload: { cleanup: VibeCleanup, cleanedSource: PublishVibeSource.successSchema, landing: LandingIdentity },
  success: VibeProposed,
  error: CodingError,
  nondeterministic: true
})
const PrepareAppend = Action.make("coding/prepare-vibe-append", {
  tier: "sealed",
  idempotencyKey: undefined,
  payload: { cleanup: VibeCleanup },
  success: AppendPreparation,
  error: CodingError,
  nondeterministic: true
})
const CreateLanding = Action.make("coding/create-vibe-landing", {
  tier: "irreversible",
  idempotencyKey: undefined,
  payload: { cleanup: VibeCleanup, preparation: AppendPreparation },
  success: LandingIdentity,
  error: CodingError,
  nondeterministic: true
})
const QueueAppend = Action.make("coding/queue-vibe-append", {
  tier: "irreversible",
  idempotencyKey: undefined,
  payload: { cleanup: VibeCleanup, preparation: AppendPreparation, landing: LandingIdentity },
  success: QueuedAppend,
  error: CodingError,
  nondeterministic: true
})
const ObserveAppend = Action.make("coding/observe-vibe-append", {
  tier: "sealed",
  idempotencyKey: undefined,
  payload: { queued: QueuedAppend, attempt: Schema.Number },
  success: Poll.CheckResult(Observed),
  error: CodingError,
  nondeterministic: true
})
const VerifyLanded = Action.make("coding/verify-vibe-landed", {
  tier: "sealed",
  idempotencyKey: undefined,
  payload: {
    cleanup: VibeCleanup,
    cleanedSource: PublishVibeSource.successSchema,
    queued: QueuedAppend,
    observed: Observed
  },
  success: VibeLanded,
  error: CodingError
})
// Local lander writes reconcile before repeating (local-landing.ts): prepare
// drops its own marked commits, fast-forward and merge observe main or the
// pull first, and the push and pull are bound to the request's branch. Keys
// let a restarted run dispatch them again instead of stopping as interrupted;
// `once` keeps failures as verdicts rather than engine retries.
const once = RetryPolicy.make({ initialMs: 1, factor: 1, maxMs: 1, maxAttempts: 1 })
/** A local lander's candidate: the cleaned tip merged onto main as one commit. */
const PrepareCandidate = Action.make("coding/prepare-vibe-candidate", {
  tier: "irreversible",
  idempotencyKey: ({ cleanup }) => cleanup.head.commitId,
  retryPolicy: once,
  payload: { cleanup: VibeCleanup },
  success: LandingCandidate,
  error: CodingError,
  nondeterministic: true
})
/** Fast-forward main to the candidate every required check passed on; otherwise evict it. */
const FastForward = Action.make("coding/fast-forward-vibe", {
  tier: "irreversible",
  idempotencyKey: ({ prepared }) => prepared.candidate.commitId,
  retryPolicy: once,
  payload: { cleanup: VibeCleanup, prepared: LandingCandidate, receipts: Schema.Array(Receipt) },
  success: VibeFastForwarded,
  error: CodingError,
  nondeterministic: true
})
/**
 * Move main along the mythical stack's green prefix. A replay after a lost
 * reply recomputes the range above the moved main and answers `unchanged`.
 */
const AdvanceGreenPrefixStep = Action.make("coding/advance-green-prefix", {
  tier: "irreversible",
  idempotencyKey: ({ tip }) => tip,
  retryPolicy: once,
  payload: GreenPrefixInput,
  success: GreenPrefixOutcome,
  error: CodingError,
  nondeterministic: true
})
/** Fast-forward main along the stack's first-parent line to the newest commit whose slow checks passed with no failed commit below it. */
export const AdvanceGreenPrefix = Flow.make("coding/AdvanceGreenPrefix", {
  description:
    "Fast-forward main to the newest commit on the mythical stack whose slow checks passed with no failed commit between it and main; never backwards.",
  payload: GreenPrefixInput,
  success: GreenPrefixOutcome,
  error: CodingError,
  body: Node.capture({}, (input) => AdvanceGreenPrefixStep.call(input))
})
const OpenLocalPull = Action.make("coding/open-vibe-local-pull", {
  tier: "irreversible",
  idempotencyKey: ({ prepared }) => prepared.candidate.commitId,
  retryPolicy: once,
  payload: { cleanup: VibeCleanup, prepared: LandingCandidate },
  success: LocalPull,
  error: CodingError,
  nondeterministic: true
})
const ObserveChecks = Action.make("coding/observe-vibe-pull-checks", {
  tier: "sealed",
  idempotencyKey: undefined,
  payload: { pull: LocalPull, attempt: Schema.Number },
  success: Poll.CheckResult(PullChecks),
  error: CodingError,
  nondeterministic: true
})
/** Merge the candidate GitHub's required checks passed, or report why GitHub keeps it open; failed checks evict. */
const MergeLocalPull = Action.make("coding/merge-vibe-local-pull", {
  tier: "irreversible",
  idempotencyKey: ({ prepared }) => prepared.candidate.commitId,
  retryPolicy: once,
  payload: { cleanup: VibeCleanup, prepared: LandingCandidate, pull: LocalPull, checks: PullChecks },
  success: VibePullRequested,
  error: CodingError,
  nondeterministic: true
})
/** A candidate whose checks could not run at all is dropped, and the run fails with the check's own error. */
const DropCandidate = Action.make("coding/drop-vibe-candidate", {
  tier: "irreversible",
  idempotencyKey: ({ prepared }) => prepared.candidate.commitId,
  retryPolicy: once,
  payload: { prepared: LandingCandidate, failure: RunCheck.errorSchema },
  success: Schema.Never,
  error: RunCheck.errorSchema,
  nondeterministic: true
})
/** GitHub's required checks, observed in durable rounds for up to an hour. */
const checksIntervalMs = 15_000, checksAttempts = 240
/** A new pull request has no checks until its CI registers them; only this many empty rounds (one minute) mean it has none. */
export const checksRegistrationAttempts = 5
const AwaitPullChecks = Poll.make("coding/AwaitVibePullChecks", {
  input: { pull: LocalPull },
  result: PullChecks,
  intervalMs: checksIntervalMs,
  maxAttempts: checksAttempts,
  onTimeout: "return-last",
  check: Node.capture({}, ({ pull, attempt }) =>
    ObserveChecks.call({ pull, attempt }).pipe(Node.catch({
      onFailure: Node.capture(
        {},
        () => Node.succeed({ satisfied: false, output: { status: "pending" as const, checks: [] } })
      )
    })))
})
/** The candidate as the checks see it: one commit on main carrying every validated change's reads and writes. */
function candidateImplementation(cleanup: VibeCleanup, prepared: LandingCandidate): Implementation
function candidateImplementation(
  cleanup: VibeCleanup,
  prepared: Planned.Planned<LandingCandidate>
): Action.PlannedPayload<Implementation>
function candidateImplementation(
  cleanup: VibeCleanup,
  prepared: LandingCandidate | Planned.Planned<LandingCandidate>
): Action.PlannedPayload<Implementation> {
  return {
    change: "landing-candidate",
    parent: prepared.main,
    atoms: [prepared.candidate],
    head: prepared.candidate,
    reads: [...new Set(cleanup.result.changes.flatMap((change) => change.implementation.reads))],
    writes: [...new Set(cleanup.result.changes.flatMap((change) => change.implementation.writes))]
  }
}
/** Every check the plan declared, once each; the candidate is checked as the whole request. */
const candidateChecks = (cleanup: VibeCleanup): ReadonlyArray<Check> => {
  const checks = new Map<string, Check>()
  for (const change of cleanup.admission.request.plan.changes) {
    for (const check of change.checks) if (!checks.has(check.id)) checks.set(check.id, check)
  }
  return [...checks.values()]
}
/** Durable rounds: a process restart resumes the wait, never re-queues the append. */
const AwaitAppend = Poll.make("coding/AwaitVibeAppend", {
  input: { queued: QueuedAppend },
  result: Observed,
  intervalMs: observationIntervalMs,
  maxAttempts: observationAttempts,
  onTimeout: "return-last",
  check: Node.capture({}, ({ queued, attempt }) =>
    ObserveAppend.call({ queued, attempt }).pipe(Node.catch({
      onFailure: Node.capture({}, () =>
        Node.succeed({
          satisfied: false,
          output: { status: "unobserved" as const, reason: "Landing observation was unavailable" }
        }))
    })))
})
export const LandVibeError = Schema.Union([
  RunCheck.errorSchema,
  Poll.Failure,
  Candidate.errorSchema,
  Propose.errorSchema
])
/** Fast-forward: the project's checks on the candidate, then main moves or the candidate is evicted. */
const fastForward = (cleanup: VibeCleanup) =>
  PrepareCandidate.call({ cleanup }).pipe(
    Node.bindPlanned(Node.capture({}, (prepared) =>
      Node.all(
        Object.fromEntries(
          candidateChecks(cleanup).map((check) => [
            check.id,
            RunCheck.call({ implementation: candidateImplementation(cleanup, prepared), check })
          ])
        )
      ).pipe(
        Node.catch({ onFailure: Node.capture({}, (failure) => DropCandidate.call({ prepared, failure })) }),
        Node.map(Node.capture({}, (receipts: Readonly<Record<string, Receipt>>) => Object.values(receipts))),
        Node.bindPlanned(Node.capture({}, (receipts) => FastForward.call({ cleanup, prepared, receipts })))
      )))
  )
/** Pull request: push the candidate, wait for GitHub's required checks, then merge or leave it open. */
const pullRequest = (cleanup: VibeCleanup) =>
  PrepareCandidate.call({ cleanup }).pipe(
    Node.bindPlanned(Node.capture({}, (prepared) =>
      OpenLocalPull.call({ cleanup, prepared }).pipe(
        Node.bindPlanned(Node.capture({}, (pull) =>
          AwaitPullChecks.child({ pull }).pipe(
            Node.bindPlanned(Node.capture({}, (checks) => MergeLocalPull.call({ cleanup, prepared, pull, checks })))
          )))
      )))
  )
/** How many times the stack may rebase one run's accepted candidate before the stack proposes it. */
const maximumProposalRebases = 3
const candidateRebased = /source_refused: reserved_candidate_rebased\b/
/**
 * Proposes a captured generation. When an earlier item's verified head or main
 * moved first, the stack rebases the candidate and refuses the stale proposal
 * (reserved_candidate_rebased); the run then captures the rebased generation
 * and proposes that one (§10.4.1: clean rebase → candidate → check → propose).
 */
const proposeCandidate = (
  plan: VibeCleanup["admission"]["request"]["plan"],
  generation: number | Planned.Planned<number>,
  rebases: number
): Node.Node<
  typeof Propose.successSchema.Type,
  CodingError | NativeCodingError,
  Action.Requirement<typeof Candidate.name | typeof Propose.name>
> =>
  // Planning expands both arms, so the last allowed proposal is built without the retry arm.
  rebases === 0 ? Propose.call({ generation }) : Propose.call({ generation }).pipe(
    Node.catch({
      error: NativeCodingError,
      onFailure: Node.capture({}, (error) =>
        Node.branch(Node.succeed(error), {
          if: Node.capture(
            {},
            (failure) => failure.code === "source_refused" && candidateRebased.test(failure.message)
          ),
          then: Node.capture({}, () =>
            Candidate.call({ plan }).pipe(
              Node.bindPlanned(
                Node.capture({}, (candidate) => proposeCandidate(plan, candidate.generation, rebases - 1))
              )
            )),
          else: Node.capture({}, (failure) => Node.fail(failure))
        }))
    })
  )
/** Return the retained result to the existing stack without moving main. */
const stackProposal = (
  cleanup: VibeCleanup,
  cleanedSource: Planned.Planned<typeof PublishVibeSource.successSchema.Type>
) =>
  Node.succeed(cleanup.admission.fromStack === true).pipe(
    Node.branch({
      if: Node.capture({}, (fromStack) => fromStack),
      then: Node.capture({}, () =>
        Candidate.call({ plan: cleanup.admission.request.plan }).pipe(
          Node.bindPlanned(
            Node.capture(
              {},
              (candidate) =>
                proposeCandidate(cleanup.admission.request.plan, candidate.generation, maximumProposalRebases)
            )
          ),
          Node.bindPlanned(Node.capture({}, (proposal) => Node.succeed({ cleanup, cleanedSource, proposal })))
        )),
      else: Node.capture({}, () => SubmitLane.call({ cleanup, cleanedSource }))
    })
  )
/** Only the stack can receive installed delivery; no legacy append fallback. */
const installedDelivery = (cleanup: VibeCleanup) =>
  PublishVibeSource.child({ source: cleanup.head, phase: "cleaned" }).pipe(
    Node.bindPlanned(Node.capture({}, (cleanedSource) =>
      Node.succeed(cleanedSource).pipe(
        Node.andThen(ReadStack.call({ cleanup })),
        Node.andThen(stackProposal(cleanup, cleanedSource))
      )))
  )
/** Hosted compatibility: retain the source before the declared landing policy. */
const backend = (cleanup: VibeCleanup) =>
  PublishVibeSource.child({ source: cleanup.head, phase: "cleaned" }).pipe(
    Node.bindPlanned(Node.capture({}, (cleanedSource) =>
      Node.succeed(cleanedSource).pipe(
        Node.andThen(ReadStack.call({ cleanup })),
        Node.branch({
          if: Node.capture({}, (stacked) => stacked),
          then: Node.capture({}, () => stackProposal(cleanup, cleanedSource)),
          else: Node.capture({}, () =>
            Node.succeed(cleanedSource).pipe(
              Node.andThen(PrepareAppend.call({ cleanup })),
              Node.bindPlanned(Node.capture({}, (preparation) =>
                CreateLanding.call({ cleanup, preparation }).pipe(
                  Node.bindPlanned(Node.capture({}, (landing) =>
                    Node.succeed(landing).pipe(
                      Node.andThen(ReadDelivery.call({ cleanup })),
                      Node.branch({
                        if: Node.capture({}, (delivery) => delivery === "pull-request"),
                        then: Node.capture({}, () => OpenPull.call({ cleanup, cleanedSource, landing })),
                        else: Node.capture({}, () =>
                          QueueAppend.call({ cleanup, preparation, landing }).pipe(
                            Node.bindPlanned(Node.capture({}, (queued) =>
                              AwaitAppend.child({ queued }).pipe(
                                Node.bindPlanned(
                                  Node.capture(
                                    {},
                                    (observed) => VerifyLanded.call({ cleanup, cleanedSource, queued, observed })
                                  )
                                )
                              )))
                          ))
                      })
                    )))
                )))
            ))
        })
      )))
  )
// Captured callbacks give the recorded plan a stable identity, so a restarted
// process rebuilds the same plan and resumes delivery instead of refusing it.
// The version covers the helpers above that the callbacks reach.
const makeLandVibe = <R>(body: (cleanup: VibeCleanup) => Node.Node<VibeDelivered, typeof LandVibeError.Type, R>) =>
  Flow.make("coding/LandVibe", {
    payload: VibeCleanup,
    success: VibeDelivered,
    error: LandVibeError,
    body: Node.capture({ version: "vibe-landing/v1" }, body)
  })
export const LandVibe = makeLandVibe((cleanup) =>
  ReadLander.call({ phase: "landing" }).pipe(
    Node.bindPlanned(Node.capture({}, (lander) =>
      Node.succeed(lander).pipe(
        Node.branch({
          if: Node.capture({}, (lander) => lander === "backend"),
          then: Node.capture({}, () => backend(cleanup)),
          else: Node.capture({}, () =>
            Node.succeed(lander).pipe(
              Node.branch({
                if: Node.capture({}, (lander) => lander === "fast-forward"),
                then: Node.capture({}, () => fastForward(cleanup)),
                else: Node.capture({}, () => pullRequest(cleanup))
              })
            ))
        })
      )))
  )
)
export const InstallLandVibe = makeLandVibe(installedDelivery)

/** The bound landing, refused when it is not a local lander. */
const requireLocal = Effect.flatMap(
  Landing,
  (landing) =>
    landing.kind !== "backend" ? Effect.succeed(landing) : Effect.fail(
      new CodingError({ code: "unavailable", message: "This host lands through the backend, not a local lander" })
    )
)
const atomsOf = (cleanup: VibeCleanup) => cleanup.result.changes.flatMap((change) => change.implementation.atoms)
const stackOperations = (install: boolean) =>
  Layer.mergeAll(
    ReadStack.toLayer(({ cleanup }) =>
      Effect.flatMap(
        requireBackend,
        (landing) =>
          Effect.flatMap(landing.readStack ?? Effect.succeed(false), (stacked) =>
            !stacked
              ? install || cleanup.admission.fromStack === true
                ? Effect.fail(new CodingError({ code: "unavailable", message: "TODO stack is unavailable" }))
                : Effect.succeed(false)
              // The stack launched this request from its base; its lane waits for the result.
              : install || cleanup.admission.fromStack === true
              ? Effect.succeed(true)
              : Effect.map(landing.readDelivery, (delivery) => delivery === "pull-request"))
      )
    ),
    SubmitLane.toLayer(({ cleanup, cleanedSource }) =>
      Effect.gen(function*() {
        const landing = yield* requireBackend, instance = yield* FlowRuntime.FlowInstance
        if (landing.submitLane === undefined) {
          return yield* invalid("This host cannot hand results to the mythical stack")
        }
        const original = cleanup.admission.originalSource
        if (cleanedSource.source.commitId !== cleanup.head.commitId || original.parentCommitIds.length !== 1) {
          return yield* invalid(
            "A stack submission requires the exact retained cleaned source and a linear original source"
          )
        }
        const lane = yield* landing.submitLane({
          workspaceId: landing.binding.workspaceId,
          base: cleanup.admission.stackBase ?? original.parentCommitIds[0]!,
          source: cleanup.head.commitId,
          requestRunId: cleanup.admission.requestExecutionId || instance.executionId,
          summary: cleanup.summary,
          ...(cleanup.admission.fromStack === true ? { plan: cleanup.admission.request.plan } : {})
        })
        return { cleanup, cleanedSource, lane }
      })
    )
  )
const backendOperations = Layer.mergeAll(
  stackOperations(false),
  Interpreter.layer(AwaitAppend),
  ReadDelivery.toLayer(() => Effect.flatMap(requireBackend, (landing) => landing.readDelivery)),
  OpenPull.toLayer(({ cleanup, cleanedSource, landing: identity }) =>
    Effect.gen(function*() {
      const landing = yield* requireBackend, instance = yield* FlowRuntime.FlowInstance
      if (cleanedSource.source.commitId !== cleanup.head.commitId) {
        return yield* invalid("Pull request requires this exact retained cleaned source")
      }
      const pullRequest = yield* landing.openPull(identity, cleanup.head.commitId, instance.executionId)
      return { cleanup, cleanedSource, landing: identity, pullRequest }
    })
  ),
  PrepareAppend.toLayer(({ cleanup }) =>
    Effect.gen(function*() {
      const landing = yield* requireBackend
      const refusal = cleanedTipRefusal(cleanup)
      if (refusal !== undefined) return yield* invalid(refusal)
      const main = yield* landing.pinMain
      const preparation = yield* landing.prepare({
        target_bookmark: "main",
        expected_commit_id: main,
        source_commit_id: cleanup.head.commitId,
        source_base_commit_id: main
      })
      // Plue computes the complete suffix after the shared immutable prefix. This
      // request's validated atoms must be that suffix's ordered tail, so earlier
      // steered implementation is covered and nothing foreign is appended as ours.
      const atoms = atomsOf(cleanup), tail = preparation.changes.slice(-atoms.length)
      if (
        tail.length !== atoms.length ||
        tail.some((change, index) =>
          change.change_id !== atoms[index]!.changeId || change.commit_id !== atoms[index]!.commitId
        )
      ) {
        return yield* invalid("Native append preparation does not end with this request's validated atoms")
      }
      return preparation
    })
  ),
  CreateLanding.toLayer(({ cleanup, preparation }) =>
    Effect.gen(function*() {
      const landing = yield* requireBackend, instance = yield* FlowRuntime.FlowInstance
      return yield* landing.create(requestIdFor(instance.executionId, "vibe-landing"), preparation, cleanup.summary)
    })
  ),
  QueueAppend.toLayer(({ cleanup, preparation, landing: identity }) =>
    Effect.flatMap(
      requireBackend,
      (landing) =>
        landing.queue(identity, preparation, {
          commit_id: preparation.source_commit_id,
          expected_commit_id: preparation.expected_commit_id,
          source_base_commit_id: preparation.source_base_commit_id,
          description: cleanup.summary
        })
    )
  ),
  ObserveAppend.toLayer(({ queued }) =>
    Effect.map(
      Effect.flatMap(requireBackend, (landing) => landing.observe(queued)),
      (observation) => ({
        satisfied: observation.status === "landed" || observation.status === "failed",
        output: observation
      })
    )
  ),
  VerifyLanded.toLayer(({ cleanup, cleanedSource, queued, observed }) =>
    Effect.gen(function*() {
      if (observed.status !== "landed") {
        return yield* new CodingError({
          code: observed.status === "failed" ? "invalid_receipt" : "unavailable",
          message: observed.status === "failed" ?
            `Existing landing policy refused append task ${queued.taskId}; inspect landing ${queued.number}`
            : `Append task ${queued.taskId} has not landed; landing ${queued.number} remains pending work, not a changed main`
        })
      }
      if (
        cleanedSource.source.commitId !== cleanup.head.commitId ||
        observed.result.landed_count !== queued.preparation.changes.length
      ) {
        return yield* invalid("Landed receipt does not bind this exact retained cleaned source")
      }
      return {
        cleanup,
        cleanedSource,
        landing: { requestId: queued.requestId, number: queued.number },
        taskId: queued.taskId,
        mainCommitId: observed.result.target_commit_id,
        landedCount: observed.result.landed_count
      }
    })
  )
)

/** Local landers remain available to hosted callers and retained histories;
 * an installed coding host never grants these main-writing operations. */
const localLandingLayers = Layer.mergeAll(
  Interpreter.layer(AwaitPullChecks),
  PrepareCandidate.toLayer(({ cleanup }) =>
    Effect.gen(function*() {
      const landing = yield* requireLocal, instance = yield* FlowRuntime.FlowInstance
      return yield* landing.prepare(cleanup, requestIdFor(instance.executionId, "vibe-landing"))
    })
  ),
  FastForward.toLayer(({ cleanup, prepared, receipts }) =>
    Effect.gen(function*() {
      const landing = yield* requireLocal
      const summary = verifySummary(candidateChecks(cleanup), candidateImplementation(cleanup, prepared), receipts)
      // A check the host could not run is an outage, not a verdict on the candidate.
      if (summary instanceof CodingError) {
        yield* landing.abandon(prepared)
        return yield* summary
      }
      if (summary.status === "failed") {
        yield* landing.abandon(prepared)
        return yield* new CodingError({
          code: "evicted",
          message: `The candidate failed required checks on main: ${summary.failed.join(", ")}`
        })
      }
      const mainCommitId = yield* landing.fastForward(prepared).pipe(
        Effect.tapError((error) => error.code === "evicted" ? landing.abandon(prepared) : Effect.void)
      )
      return { cleanup, prepared, mainCommitId, receipts }
    })
  ),
  Interpreter.layer(AdvanceGreenPrefix),
  AdvanceGreenPrefixStep.toLayer((input) =>
    Effect.flatMap(requireLocal, (landing) => landing.advanceGreenPrefix(input))
  ),
  OpenLocalPull.toLayer(({ prepared }) =>
    Effect.gen(function*() {
      const landing = yield* requireLocal, instance = yield* FlowRuntime.FlowInstance
      return yield* landing.openPull(prepared, requestIdFor(instance.executionId, "vibe-landing"))
    })
  ),
  DropCandidate.toLayer(({ prepared, failure }) =>
    Effect.gen(function*() {
      const landing = yield* requireLocal
      yield* landing.abandon(prepared).pipe(
        Effect.catch((error) => Effect.logWarning(`The unchecked candidate was not dropped: ${error.message}`))
      )
      return yield* Effect.fail(failure)
    })
  ),
  ObserveChecks.toLayer(({ pull, attempt }) =>
    Effect.map(
      Effect.flatMap(requireLocal, (landing) => landing.observeChecks(pull)),
      (checks) => {
        const unregistered = checks.status === "passed" && checks.checks.length === 0 &&
          attempt < checksRegistrationAttempts
        const output = unregistered ? { status: "pending" as const, checks: [] } : checks
        return { satisfied: output.status !== "pending", output }
      }
    )
  ),
  MergeLocalPull.toLayer(({ cleanup, prepared, pull, checks }) =>
    Effect.gen(function*() {
      const landing = yield* requireLocal
      if (checks.status === "failed") {
        return yield* new CodingError({
          code: "evicted",
          message: `Pull request #${pull.number} failed required checks: ${
            checks.checks.filter((check) => check.bucket === "fail" || check.bucket === "cancel").map((check) =>
              check.name
            ).join(", ")
          }`
        })
      }
      if (checks.status === "pending") {
        return yield* new CodingError({
          code: "unavailable",
          message: `Pull request #${pull.number} still has pending required checks; it stays open, not landed`
        })
      }
      const merge = yield* landing.merge(pull, prepared)
      return { cleanup, prepared, pullRequest: pull, merge }
    })
  )
)

export const backendLandingLayers = Layer.merge(Interpreter.layer(InstallLandVibe), stackOperations(true))
export const landingLayers = Layer.mergeAll(Interpreter.layer(LandVibe), backendOperations, localLandingLayers)
