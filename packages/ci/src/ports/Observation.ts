/**
 * The observation port: inspection of an isolated tree snapshot, tool
 * proposals and analysis, each answered under the demand's join key.
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import * as Data from "effect/Data"
import type * as Effect from "effect/Effect"
import type { Answer, Commit, Demand } from "../chain/Model.ts"

/**
 * Why an observation could not be made; the demand stays pending and visible.
 *
 * @category errors
 * @since 1.0.0
 */
export class ObservationError extends Data.TaggedError("ObservationError")<{
  readonly reason: "missing_object" | "unsupported" | "unavailable"
  readonly key: string
}> {}

/**
 * The observation port.
 *
 * @category services
 * @since 1.0.0
 */
export interface ObservationShape {
  /**
   * Read workflows, units and blockers of a tree without executing repository code. Given `commit`, the commit being
   * derived whose tree it is, the inspection also witnesses the jobs it removes from its first parent.
   */
  readonly inspect: (
    key: string,
    demand: Extract<Demand, { readonly kind: "inspect" }>,
    commit?: Commit
  ) => Effect.Effect<Answer, ObservationError>
  /** Propose allowlisted tool plugins for the inventory of `commit`, the commit being derived. */
  readonly proposeTools: (
    key: string,
    demand: Extract<Demand, { readonly kind: "proposeTools" }>,
    commit: Commit
  ) => Effect.Effect<Answer, ObservationError>
  /**
   * Measure per-unit signals and optimistic assumptions for a graph of `commit`, the commit being derived: any
   * commit the host's private repository holds, a rebased survivor or a counterfactual tree included.
   */
  readonly analyze: (
    key: string,
    demand: Extract<Demand, { readonly kind: "analyze" }>,
    commit: Commit
  ) => Effect.Effect<Answer, ObservationError>
}

/**
 * The Layer 1 observation port.
 *
 * @category services
 * @since 1.0.0
 */
export class Observation extends Context.Service<Observation, ObservationShape>()("smithers-ci/ports/Observation") {}
