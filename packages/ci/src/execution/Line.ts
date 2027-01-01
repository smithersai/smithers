/**
 * Shared plumbing of the Layer 1 interpreters: load a line from the journal,
 * fold one core event through the pure reducer and commit the step (its
 * requests enter the outbox in the same commit), and read the outbox.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { CoreEvent, Requested, State, Transition } from "../chain/index.ts"
import { reduce, stateDigest } from "../chain/index.ts"
import { Journal, type JournalError, Keyring } from "../ports/index.ts"

/**
 * Why an interpreter could not work on a line.
 *
 * @category errors
 * @since 1.0.0
 */
export class LineError extends Data.TaggedError("LineError")<{
  readonly reason: "unknown_line" | "port" | "conflict"
  readonly lineage: string
  readonly detail: string
}> {}

/**
 * A journal failure as a line failure.
 *
 * @category errors
 * @since 1.0.0
 * @throws {never}
 */
export const fromJournal = (error: JournalError): LineError =>
  new LineError({
    reason: error.reason === "conflict" ? "conflict" : "port",
    lineage: error.lineage,
    detail: `journal:${error.reason}`
  })

/**
 * The latest committed state of a line that has accepted at least one step.
 *
 * @category lines
 * @since 1.0.0
 * @throws {never}
 */
export const loadLine = (lineage: string): Effect.Effect<State, LineError, Journal> =>
  Effect.gen(function*() {
    const journal = yield* Journal
    const state = yield* Effect.mapError(journal.load(lineage), fromJournal)
    if (state === null) return yield* new LineError({ reason: "unknown_line", lineage, detail: "no committed state" })
    return state
  })

/**
 * Commit `next` in place of `before` with the requests and facts of the step.
 *
 * @category lines
 * @since 1.0.0
 * @throws {never}
 */
export const commitStep = (
  before: State,
  step: Transition
): Effect.Effect<void, LineError, Journal> =>
  Effect.gen(function*() {
    const journal = yield* Journal
    yield* Effect.mapError(
      journal.commit({
        before: stateDigest(before),
        state: step.state,
        verdict: null,
        decision: null,
        requests: step.requests,
        facts: step.facts
      }),
      fromJournal
    )
  })

/**
 * Reduce one core event over `state` with the host's `Keyring`, when it provides one, and commit the transition.
 *
 * @category lines
 * @since 1.0.0
 * @throws {never}
 */
export const applyEvent = (state: State, event: CoreEvent): Effect.Effect<Transition, LineError, Journal> =>
  Effect.gen(function*() {
    const keyring = Option.getOrElse(yield* Effect.serviceOption(Keyring), () => [])
    const transition = reduce(state, event, keyring)
    yield* commitStep(state, transition)
    return transition
  })

/**
 * The unacknowledged requests of a line whose demand is one of `kinds`, in request order.
 *
 * @category lines
 * @since 1.0.0
 * @throws {never}
 */
export const pendingOf = (
  lineage: string,
  kinds: ReadonlyArray<Requested["demand"]["kind"]>
): Effect.Effect<ReadonlyArray<Requested>, LineError, Journal> =>
  Effect.gen(function*() {
    const journal = yield* Journal
    const outbox = yield* Effect.mapError(journal.outbox(lineage), fromJournal)
    return outbox.filter((request) => kinds.includes(request.demand.kind))
  })

/**
 * Acknowledge one handled request.
 *
 * @category lines
 * @since 1.0.0
 * @throws {never}
 */
export const acknowledge = (lineage: string, key: string): Effect.Effect<void, LineError, Journal> =>
  Effect.gen(function*() {
    const journal = yield* Journal
    yield* Effect.mapError(journal.acknowledge(lineage, key), fromJournal)
  })
