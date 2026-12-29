import { pluralize } from "../text/pluralize.ts"
import type { Changes } from "./changesSchema.ts"

/**
 * What moved since the previous walkthrough of this change, in one phrase, or
 * `""` when there is no earlier one.
 *
 * @since 1.0.0
 * @category constructors
 */
export function sinceSummary({ files, previous }: Pick<Changes, "files" | "previous">): string {
  if (previous === undefined) return ""
  const counted = (since: string) => files.filter((file) => file.since === since).length
  const parts: Array<[number, string]> = [
    [counted("edited"), "edited again"],
    [counted("new"), "new"],
    [counted("same"), "the same"],
    [previous.dropped.length, "no longer in this change"]
  ]
  return parts.filter(([count]) => count > 0).map(([count, what]) => `${pluralize(count, "file")} ${what}`).join(", ")
}
