import * as Schema from "effect/Schema"
import { withDefault } from "../schema/withDefault.ts"
import { ReviewComment } from "./reviewCommentSchema.ts"

/**
 * What a review seat is asked for, one file at a time.
 *
 * It asks only for what the flow cannot measure. Live models given
 * `completed_with_errors` used it to say they had found errors in the code, and
 * given `warnings` noted that other files were out of view. The flow reads both
 * as a review that did not finish, so a confirmed SQL injection came back
 * `incomplete` instead of `fail`. Truncation and failed calls are counted by
 * `finalizeNativeReview`.
 *
 * `comments` has no default: an answer without it said nothing about the file,
 * and must not read as a clean pass.
 *
 * `NativeReviewAgentOutput` is what the flow stores, and still decodes the
 * wider answers of earlier runs.
 *
 * @since 1.0.0
 * @category schemas
 */
export const FileReviewAnswer = Schema.Struct({
  status: withDefault(Schema.Literals(["success", "failed"]), "success" as const),
  message: withDefault(Schema.String, ""),
  comments: Schema.mutable(Schema.Array(ReviewComment))
})
