/**
 * The envelope a durable run's state is persisted inside.
 *
 * The engine never stores a flow's payload bare — it wraps it in a versioned
 * struct, so a store row written by an older build decodes under a known
 * shape instead of being guessed at. `version` is a literal rather than a
 * number for exactly that reason: a future revision adds a new literal and
 * both remain decodable.
 *
 * Time travel reads these rows too, deriving the state AT a frame by
 * replaying run-decision records rather than trusting the row's latest value.
 *
 * @since 0.1.0
 */

import { CapabilityPattern } from "@smthrs/capability/Capability"
import { Flow } from "@smthrs/flow"
import * as Context from "effect/Context"
import * as Schema from "effect/Schema"

/** @private */
const PositiveSafeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/**
 * What a linked child does when the run that spawned it ends.
 *
 * `cancel` is the default and the shape a `.child()` boundary takes: the
 * parent is waiting on this child, so a parent that stops waiting — because it
 * completed, failed, or was cancelled — leaves nothing behind. `detach` is the
 * shape a fire-and-forget spawn takes: the parent deliberately did not wait,
 * so the child outlives it and keeps its own claim and its own journal.
 *
 * The policy is recorded on the CHILD rather than on the edge because it is a
 * property of how the child was started, and because a child with two parents
 * (the diamond `flows_run_parents` permits) must answer the question once.
 *
 * @since 0.1.0
 * @category schemas
 */
export const OnParentExit = Schema.Literals(["cancel", "detach"])

/**
 * The value form of {@link OnParentExit}.
 *
 * @since 0.1.0
 * @category models
 */
export type OnParentExit = typeof OnParentExit.Type

/**
 * Bounded, redacted terminal failure facts. Optional on historical run state.
 * @category schemas
 * @since 1.0.0
 */
export const Failure = Schema.Struct({
  executionId: Schema.optionalKey(Schema.String),
  tag: Schema.String,
  message: Schema.String,
  nodeId: Schema.optionalKey(Schema.String),
  action: Schema.optionalKey(Schema.String),
  attempts: Schema.NullOr(Schema.Number),
  retryable: Schema.Boolean
})
/**
 * Operator-facing failure facts persisted with the terminal transition.
 * @category models
 * @since 1.0.0
 */
export type Failure = typeof Failure.Type

const unknownWrite = {
  reason: "outcome-unknown",
  message: "This action may have completed. Smithers stopped because it has no idempotency key.",
  next: "Check the destination for the original write before starting another run."
} as const

/**
 * A retry refusal can be terminal in the journal while the external outcome
 * remains unknown. Classify only the durable tag, including older records
 * whose message was just "[object]". Never infer it from user error text.
 * @category getters
 * @since 1.0.0
 */
export const writeRecovery = (tag: string | undefined): typeof unknownWrite | undefined =>
  tag === "@smthrs/flow/IrreversibleRetryRequiresIdempotencyKey" ? unknownWrite : undefined

/**
 * Origin of one cause reason, retained separately from the primary diagnostic.
 * @category schemas
 * @since 1.0.0
 */
export const FailureCoordinates = Schema.Struct({
  executionId: Schema.String,
  action: Schema.optionalKey(Schema.String),
  nodeId: Schema.optionalKey(Schema.String),
  attempts: Schema.NullOr(PositiveSafeInt)
})

/**
 * A flow annotation naming the output contract its runs are admitted with.
 *
 * A flow opts in with `flow.annotate(OutputContract, digest)`. Each run it
 * admits records the digest. Reusing the run's id under another digest is an
 * identity conflict, and only a registration declaring the same digest drives
 * the run. Flows that declare none keep their existing behavior.
 *
 * Reserved for the packages that declare flows on an author's behalf.
 *
 * @since 1.0.0
 * @category annotations
 */
export const OutputContract = Context.Reference<string | undefined>(
  "@smthrs/engine-store/RunState/OutputContract",
  { defaultValue: () => undefined }
)

/**
 * A flow annotation naming the declaration its stored payloads are bound to.
 *
 * It suits a flow whose payload codec reads only payloads stored under its own
 * declaration. `value` is that declaration. `recorded` reads the one named by an
 * encoded payload, and answers `undefined` when the payload is not well formed.
 * It runs before a run is claimed, so it must be pure and must not throw.
 *
 * A registration never drives a run recorded under another declaration, which
 * leaves the run for a matching worker. Payloads that name no declaration, and
 * flows without this annotation, keep their existing behavior.
 *
 * Reserved for the packages that declare flows on an author's behalf.
 *
 * @since 1.0.0
 * @category annotations
 */
export const PayloadDeclaration = Context.Reference<
  { readonly value: string; readonly recorded: (payload: unknown) => string | undefined } | undefined
>(
  "@smthrs/engine-store/RunState/PayloadDeclaration",
  { defaultValue: () => undefined }
)

/**
 * The versioned state stored for a durable flow run: which flow it is, the
 * encoded `payload` it was started with, and — as they arrive — its
 * `result` and its cancellation timestamp.
 *
 * `parentExecutionId` is present only on a child run, and is what makes a
 * spawned subflow reachable from the run that spawned it. `onParentExit`
 * travels with it: it is what the parent's terminal transition reads to decide
 * whether this child ends with it.
 *
 * @since 0.1.0
 * @category schemas
 */
export const RunState = Schema.Struct({
  version: Schema.Literal(1),
  flowName: Schema.NonEmptyString,
  payload: Schema.Unknown,
  capabilityCeilings: Schema.optionalKey(Schema.Array(Schema.Array(CapabilityPattern))),
  // The `OutputContract` the run's flow declared at admission. Only a
  // registration declaring the same one may drive the run. Absent on a run
  // admitted before the field existed, by a flow that declares none, or by a
  // handoff: any registration of the flow drives those.
  outputContract: Schema.optionalKey(Schema.NonEmptyString),
  // Key origins are immutable fork metadata, independent of the chosen frame.
  // Copied attempts, not ancestry alone, authorize reuse of an origin's key.
  forkKeyRunIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  // A retry from a step (`FlowRuntime.retryFrom`): the settled run it
  // replays, the node it runs from (absent on a carried child, which replays
  // whole), and the source's `.child()` boundary nodes that settled before
  // that node. Opening one of those boundaries again carries the child the
  // source opened there. Immutable from admission, like `forkKeyRunIds`.
  retryFrom: Schema.optionalKey(Schema.Struct({
    source: Schema.NonEmptyString,
    step: Schema.optionalKey(Schema.NonEmptyString),
    boundaries: Schema.Array(Schema.NonEmptyString)
  })),
  parentExecutionId: Schema.optionalKey(Schema.NonEmptyString),
  onParentExit: Schema.optionalKey(OnParentExit),
  maxRounds: Schema.optionalKey(PositiveSafeInt),
  // The lineage deadline a round after a handoff runs under, copied from the
  // `Flow.Handoff` that opened it.
  deadline: Schema.optionalKey(Flow.LineageDeadline),
  result: Schema.optionalKey(Schema.Unknown),
  failure: Schema.optionalKey(Failure),
  failureSites: Schema.optionalKey(Schema.Array(Schema.NullOr(FailureCoordinates))),
  // `run` is the cancellation run its flow declared (`Flow.OnCancel`), admitted with the cancellation.
  cancellation: Schema.optionalKey(Schema.Struct({
    interruptedAtMs: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
    run: Schema.optionalKey(Schema.NonEmptyString)
  })),
  // Who started the run and when it was admitted, as its usage metrics label
  // it (`@smthrs/flow` `RunMetrics`): the door and the actor kind, never who.
  // Every round of a lineage carries its first round's, so the lineage's
  // settlement measures from the first admission. Absent on a run admitted
  // before the field existed.
  origin: Schema.optionalKey(Schema.Struct({
    door: Schema.String,
    actor: Schema.String,
    admittedAtMs: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
  })),
  // When the run parked on its current durable wait, and on what, so the
  // resume that ends the wait measures it even in another process.
  parked: Schema.optionalKey(Schema.Struct({
    atMs: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
    kind: Schema.String
  }))
})

/**
 * The value form of {@link RunState}.
 *
 * @since 0.1.0
 * @category models
 */
export type RunState = typeof RunState.Type

/**
 * Why a driver released a run it still owned, recorded on its
 * `interrupt-released` run decision.
 *
 * `lease-lapsed` means the host went `unconfirmedMs` without confirming its
 * run lease (a stalled or overloaded host), so the heartbeat loop stopped the
 * run's work before a peer could take it. `yielded` means a hosted drive
 * spent its budget (`EngineStore.drive`'s `budgetMs`) and released the run
 * at a step boundary for its host to drive again at once. `interrupted` is
 * any other interruption that was not a cancellation, usually a host
 * shutdown. `defect` means the drive died, for example on a storage error
 * after it took the run, and released the run so it is driven again rather
 * than left owned by a process that still lives.
 *
 * Decisions written before this field existed carry no cause; read them with
 * {@link releaseCauseOf}, which answers `undefined` for them.
 *
 * @since 1.0.0
 * @category schemas
 */
export const ReleaseCause = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("lease-lapsed"),
    unconfirmedMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  }),
  Schema.Struct({ kind: Schema.Literal("yielded") }),
  Schema.Struct({ kind: Schema.Literal("interrupted") }),
  Schema.Struct({ kind: Schema.Literal("defect") })
])

/**
 * The value form of {@link ReleaseCause}.
 *
 * @since 1.0.0
 * @category models
 */
export type ReleaseCause = typeof ReleaseCause.Type

const decodeReleaseCause = Schema.decodeUnknownOption(ReleaseCause)

/**
 * The release cause a run decision payload records, or `undefined` for a
 * decision that is not `interrupt-released`, one written before causes were
 * recorded, or one whose cause does not decode.
 *
 * @since 1.0.0
 * @category decoding
 */
export const releaseCauseOf = (decision: unknown): ReleaseCause | undefined => {
  if (decision === null || typeof decision !== "object") return undefined
  const record = decision as { readonly decision?: unknown; readonly cause?: unknown }
  if (record.decision !== "interrupt-released") return undefined
  const decoded = decodeReleaseCause(record.cause)
  return decoded._tag === "Some" ? decoded.value : undefined
}
