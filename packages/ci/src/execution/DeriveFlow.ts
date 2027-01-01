/**
 * The durable interpreter of `derive(s, c)` and `resume(s, f, reply)`: it
 * answers each inspection and analysis demand through the observation port
 * under the demand's deterministic join key, folds the reply back through the
 * pure reducer, and commits the accepted step once. A reply under another key,
 * subject, epoch or issuer is refused by the reducer; the refusal is stored
 * for diagnostics and never advances the line.
 *
 * @since 1.0.0
 */

import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { Answer, Commit as CommitType, Demand, Done, LineInit, Need, Refusal, State } from "../chain/index.ts"
import { Commit, derive, initialState, Issuer, lineageOf, resume, stateDigest, Verdict } from "../chain/index.ts"
import { Journal, Observation, type ObservationError } from "../ports/index.ts"
import { fromJournal, LineError } from "./Line.ts"

/**
 * The identity and authority of a line, as a flow payload.
 *
 * @category schemas
 * @since 1.0.0
 */
export const LineInitSchema = Schema.Struct({
  tenant: Schema.NonEmptyString,
  repo: Schema.NonEmptyString,
  line: Schema.NonEmptyString,
  issuers: Schema.Array(Issuer),
  trust: Schema.optionalKey(Schema.NonEmptyString),
  rules: Schema.optionalKey(Schema.NonEmptyString),
  toolset: Schema.optionalKey(Schema.NonEmptyString)
})

/**
 * What one derivation did: accepted the commit with its verdict, or refused it unchanged.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Derived = Schema.Struct({
  tag: Schema.Literals(["accepted", "refused"]),
  reason: Schema.NullOr(Schema.NonEmptyString),
  verdict: Schema.NullOr(Verdict)
})

/**
 * The decoded {@link Derived}.
 *
 * @category models
 * @since 1.0.0
 */
export type Derived = typeof Derived.Type

const observe = (need: Need): Effect.Effect<Answer, ObservationError, Observation> =>
  Effect.gen(function*() {
    const observation = yield* Observation
    return need.demand.kind === "inspect"
      ? yield* observation.inspect(need.key, need.demand, need.resume.commit)
      : yield* observation.analyze(
        need.key,
        need.demand as Extract<Demand, { readonly kind: "analyze" }>,
        need.resume.commit
      )
  })

const refusedStep = (state: State, reason: string) =>
  Effect.gen(function*() {
    const journal = yield* Journal
    // A refusal never changes the line; its reason is kept beside the unchanged state for diagnostics.
    yield* Effect.mapError(
      journal.commit({
        before: stateDigest(state),
        state,
        verdict: null,
        decision: null,
        requests: [],
        facts: [`refused:${reason}`]
      }),
      fromJournal
    )
    return { tag: "refused" as const, reason, verdict: null }
  })

/**
 * Derive one integrated commit on a line: observe, resume, and commit the accepted step.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const deriveCommit = (
  init: LineInit,
  commit: CommitType
): Effect.Effect<Derived, LineError, Journal | Observation> =>
  Effect.gen(function*() {
    const journal = yield* Journal
    const lineage = lineageOf(init.tenant, init.repo, init.line)
    const state = (yield* Effect.mapError(journal.load(lineage), fromJournal)) ?? initialState(init)
    let result: Need | Done | Refusal = derive(state, commit)
    // The reducer asks for an inspection, then an analysis, then answers: the loop ends.
    while (result.tag === "need") {
      const need: Need = result
      const reply = yield* Effect.mapError(
        observe(need),
        (error) => new LineError({ reason: "port", lineage, detail: `observation:${error.reason}` })
      )
      result = resume(state, need.resume, reply)
    }
    if (result.tag === "refused") return yield* refusedStep(state, result.reason)
    yield* Effect.mapError(
      journal.commit({
        before: stateDigest(state),
        state: result.state,
        verdict: result.verdict,
        decision: result.decision,
        requests: [],
        facts: [`accepted:${commit.oid}`]
      }),
      fromJournal
    )
    return { tag: "accepted" as const, reason: null, verdict: result.verdict }
  })

/**
 * The durable step deriving one commit.
 *
 * @category flows
 * @since 1.0.0
 */
export const DeriveStep = Action.make("ci/l1/DeriveStep", {
  payload: { line: LineInitSchema, commit: Commit },
  success: Derived,
  error: Schema.String
})

/**
 * The durable flow deriving one commit on one line.
 *
 * @category flows
 * @since 1.0.0
 */
export const DeriveFlow = Flow.make("ci/l1/derive", {
  description: "Derive one integrated commit on one line.",
  modelInvocable: false,
  payload: { line: LineInitSchema, commit: Commit },
  success: Derived,
  error: Schema.String,
  body: Node.capture({}, (payload) => DeriveStep.call(payload))
})

/**
 * A line failure as the durable step's error text.
 *
 * @category flows
 * @since 1.0.0
 * @throws {never}
 */
export const errorText = (error: LineError): string => `${error.reason}:${error.detail}`

/**
 * Registers {@link DeriveFlow} with the host's flow engine over the journal and observation ports.
 *
 * @category layers
 * @since 1.0.0
 */
export const layer = Interpreter.layerWithImplementations(
  DeriveFlow,
  DeriveStep.toLayer(({ commit, line }) => Effect.mapError(deriveCommit(line, commit), errorText))
)
