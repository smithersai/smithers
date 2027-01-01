/**
 * The cache authority port: trust-scoped quarantine (fencing reads across
 * every cache layer before any conditional delete) and the asynchronous
 * agent work of cache triage (fix proposals and recurrence judgments).
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import * as Data from "effect/Data"
import type * as Effect from "effect/Effect"
import type { Answer, Demand } from "../chain/Model.ts"

/**
 * Why the cache authority could not act; a quarantine failure keeps reads fenced.
 *
 * @category errors
 * @since 1.0.0
 */
export class CacheAuthorityError extends Data.TaggedError("CacheAuthorityError")<{
  readonly reason: "unavailable" | "rejected"
  readonly key: string
}> {}

/**
 * The cache authority port.
 *
 * @category services
 * @since 1.0.0
 */
export interface CacheAuthorityShape {
  /** Quarantine keys within one trust scope, then delete them conditionally. */
  readonly quarantine: (
    key: string,
    demand: Extract<Demand, { readonly kind: "quarantineCache" }>
  ) => Effect.Effect<void, CacheAuthorityError>
  /** Ask for a general fix of an actionable case and its independent validation. */
  readonly proposeFix: (
    key: string,
    demand: Extract<Demand, { readonly kind: "proposeCacheFix" }>
  ) => Effect.Effect<Answer, CacheAuthorityError>
  /** Ask whether a recurring pattern is inherent. */
  readonly judge: (
    key: string,
    demand: Extract<Demand, { readonly kind: "judgeBenignRecurrence" }>
  ) => Effect.Effect<Answer, CacheAuthorityError>
}

/**
 * The Layer 1 cache authority port.
 *
 * @category services
 * @since 1.0.0
 */
export class CacheAuthority
  extends Context.Service<CacheAuthority, CacheAuthorityShape>()("smithers-ci/ports/CacheAuthority")
{}
