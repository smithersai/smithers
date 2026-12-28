import type { DiffRecord } from "../git/diffRecord.ts"
import type { Changes } from "./changesSchema.ts"
import { editId } from "./editId.ts"
import type { ReviewManifest } from "./reviewManifest.ts"

/**
 * Gives every changed file its edit id and, when there is an earlier
 * walkthrough of this change, says how the file differs from it.
 *
 * A file whose id cannot be known counts as edited: the reader looks at it
 * again rather than being told to skip it. An earlier walkthrough sharing no
 * file with this change says nothing about it and is left out.
 *
 * @since 1.0.0
 * @category constructors
 */
export function trackEdits(changes: Changes, diffs: Array<DiffRecord>, previous: ReviewManifest | null): Changes {
  const files = changes.files.map((file, index) => ({ ...file, edit: editId(diffs[index]!) }))
  const seen = new Map(previous?.files.map((file) => [file.path, file.edit]))
  if (previous === null || !files.some((file) => seen.has(file.path))) return { ...changes, files }
  const current = new Set(files.map((file) => file.path))
  return {
    ...changes,
    files: files.map((file) => {
      const before = seen.get(file.path)
      return {
        ...file,
        since: before === undefined
          ? "new" as const
          : file.edit !== "" && before === file.edit
          ? "same" as const
          : "edited" as const
      }
    }),
    previous: {
      generatedAt: previous.generatedAt,
      head: previous.revision.head.commit,
      dropped: previous.files.filter((file) => !current.has(file.path)).map((file) => file.path)
    }
  }
}
