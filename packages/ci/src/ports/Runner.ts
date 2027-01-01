/**
 * The runner port: full deterministic measurement of a subject (answered with
 * an attested proof) and reconciliation probes (answered with an outcome and
 * failure fingerprint).
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import * as Data from "effect/Data"
import type * as Effect from "effect/Effect"
import type { Answer, Demand } from "../chain/Model.ts"

/**
 * Why a run produced no answer; an incomplete run is never reported as a pass.
 *
 * @category errors
 * @since 1.0.0
 */
export class RunnerError extends Data.TaggedError("RunnerError")<{
  readonly reason: "cancelled" | "lost" | "unavailable"
  readonly key: string
}> {}

/**
 * The runner port.
 *
 * @category services
 * @since 1.0.0
 */
export interface RunnerShape {
  /** Run every planned unit of a subject and answer with its proof. */
  readonly measure: (
    key: string,
    demand: Extract<Demand, { readonly kind: "measure" }>
  ) => Effect.Effect<Answer, RunnerError>
  /** Run one reconciliation probe and answer with its outcome. */
  readonly probe: (
    key: string,
    demand: Extract<Demand, { readonly kind: "probe" }>
  ) => Effect.Effect<Answer, RunnerError>
}

/**
 * The Layer 1 runner port.
 *
 * @category services
 * @since 1.0.0
 */
export class Runner extends Context.Service<Runner, RunnerShape>()("smithers-ci/ports/Runner") {}
