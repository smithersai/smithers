import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { ReviewRevision } from "../workflow/reviewRevisionSchema.ts"
import type { ReviewTarget } from "../workflow/reviewTargetSchema.ts"
import type { Changes } from "./changesSchema.ts"

const OPEN = `<script type="application/json" id="smithers-review-manifest">`
const CLOSE = "</script>"

/**
 * What a walkthrough records about itself, so the next one can say what
 * changed since.
 *
 * @since 1.0.0
 * @category schemas
 */
export const ReviewManifest = Schema.Struct({
  version: Schema.Literal(1),
  mode: Schema.String,
  ref: Schema.String,
  revision: ReviewRevision,
  generatedAt: Schema.String,
  /** Each changed path and the id of its edit (`editId`). */
  files: Schema.Array(Schema.Struct({ path: Schema.String, edit: Schema.String }))
})

/**
 * A decoded manifest.
 *
 * @since 1.0.0
 * @category models
 */
export type ReviewManifest = typeof ReviewManifest.Type

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(ReviewManifest))

/**
 * The manifest element for a walkthrough's page, or `""` when the review
 * carries no revision or edit ids to record.
 *
 * @since 1.0.0
 * @category constructors
 */
export function manifestElement(target: ReviewTarget, changes: Changes, generatedAt: string): string {
  if (target.revision === undefined || changes.files.some((file) => file.edit === undefined)) return ""
  const manifest: ReviewManifest = {
    version: 1,
    mode: target.mode,
    ref: target.ref,
    revision: target.revision,
    generatedAt,
    files: changes.files.map((file) => ({ path: file.path, edit: file.edit ?? "" }))
  }
  // A path may hold `</script>`; `<` never appears in the element's own text.
  return `${OPEN}${JSON.stringify(manifest).replaceAll("<", "\\u003c")}${CLOSE}`
}

/**
 * Reads the manifest back from a walkthrough's HTML.
 *
 * @since 1.0.0
 * @category constructors
 */
export function readManifest(html: string): ReviewManifest | null {
  const start = html.indexOf(OPEN)
  const end = html.indexOf(CLOSE, start + OPEN.length)
  if (start < 0 || end < 0) return null
  return Option.getOrNull(decode(html.slice(start + OPEN.length, end)))
}
