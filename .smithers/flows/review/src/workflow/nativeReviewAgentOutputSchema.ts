import * as Schema from "effect/Schema"
import { arrayOf, withDefault } from "../schema/withDefault.ts"
import { ReviewComment } from "./reviewCommentSchema.ts"
import { ReviewSummary } from "./reviewSummarySchema.ts"
import { ReviewWarning } from "./reviewWarningSchema.ts"

/**
 * One file's answer as the flow stores and folds it. `FileReviewAnswer` is the
 * narrower shape a seat is asked for.
 *
 * No field is required, so an answer stored by an earlier version decodes.
 * `finalizeNativeReview` enforces scope, anchoring, and de-duplication.
 */
export const NativeReviewAgentOutput = Schema.Struct({
  status: withDefault(
    Schema.Literals(["success", "completed_with_warnings", "completed_with_errors", "failed"]),
    "success" as const
  ),
  message: withDefault(Schema.String, ""),
  summary: Schema.optionalKey(Schema.NullOr(ReviewSummary)),
  comments: arrayOf(ReviewComment),
  warnings: Schema.optionalKey(Schema.Array(ReviewWarning))
})

/**
 * A decoded per-file answer.
 *
 * @since 1.0.0
 * @category models
 */
export type NativeReviewAgentOutput = typeof NativeReviewAgentOutput.Type
