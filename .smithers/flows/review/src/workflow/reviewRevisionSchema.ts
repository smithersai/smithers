import * as Schema from "effect/Schema"

/**
 * One end of the change: the commit it was read from.
 *
 * `commit` is a full commit id, empty for a root commit's missing parent and
 * for Git changes that are not committed yet. `url` is where that commit's
 * files can be read on the web, and is empty unless a remote is known to hold
 * the commit, so a walkthrough never links to a page that does not exist.
 *
 * @since 1.0.0
 * @category schemas
 */
export const RevisionSide = Schema.Struct({
  commit: Schema.String,
  url: Schema.String
})

/**
 * A decoded revision side.
 *
 * @since 1.0.0
 * @category models
 */
export type RevisionSide = typeof RevisionSide.Type

/**
 * The two commits a change was read between. A branch name moves; these do
 * not, so every line number a review reports stays checkable.
 *
 * @since 1.0.0
 * @category schemas
 */
export const ReviewRevision = Schema.Struct({
  base: RevisionSide,
  head: RevisionSide,
  /** Set for a jj merge: it was read against all its parents merged, and `base` is only the first. */
  merged: Schema.optional(Schema.Boolean)
})

/**
 * A decoded revision.
 *
 * @since 1.0.0
 * @category models
 */
export type ReviewRevision = typeof ReviewRevision.Type
