import * as Schema from "effect/Schema"
import { ReviewMode } from "./reviewModeSchema.ts"
import { ReviewRevision } from "./reviewRevisionSchema.ts"

/**
 * The resolved change set: which repository, read which way, at which ref.
 *
 * @since 1.0.0
 * @category schemas
 */
export const ReviewTarget = Schema.Struct({
  repoDir: Schema.String,
  mode: ReviewMode,
  ref: Schema.String,
  /** The commits `ref` named when the review read them; absent on results stored before they were kept. */
  revision: Schema.optional(ReviewRevision)
})

/**
 * A decoded review target.
 *
 * @since 1.0.0
 * @category models
 */
export type ReviewTarget = typeof ReviewTarget.Type
