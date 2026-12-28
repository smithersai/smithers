import { createHash } from "node:crypto"
import type { DiffRecord } from "../git/diffRecord.ts"

/**
 * Names one file's edit by its content, so a later review can tell whether the
 * reader has seen it.
 *
 * Line positions and blob ids are left out: a rebase moves them without
 * changing the edit. The three context lines around each hunk stay in, so an
 * edit whose surroundings changed counts as a different one. A binary file is
 * named by its blob ids instead, and gets `""`, which matches nothing, when
 * Git reports none.
 *
 * @since 1.0.0
 * @category constructors
 */
export function editId(record: DiffRecord): string {
  const hash = createHash("sha256")
  let inHunk = false
  let blobs = false
  // How many blank lines end a record depends on what followed it in the whole diff.
  for (const line of record.diff.replace(/\n+$/, "").split("\n")) {
    if (line.startsWith("@@ ")) {
      inHunk = true
      hash.update("@@\n")
    } else if (!inHunk && line.startsWith("index ")) {
      blobs = true
      if (record.isBinary) hash.update(`${line}\n`)
    } else hash.update(`${line}\n`)
  }
  return record.isBinary && !blobs ? "" : hash.digest("hex")
}
