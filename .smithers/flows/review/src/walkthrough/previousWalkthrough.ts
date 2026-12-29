import { isAbsolute, relative, resolve, sep } from "node:path"
import { revisionsFor } from "../git/revisions.ts"
import { io, runIo } from "../io.ts"
import type { ReviewTarget } from "../workflow/reviewTargetSchema.ts"
import { readManifest, type ReviewManifest } from "./reviewManifest.ts"

/** Far above any walkthrough written so far; a larger file at that path is not one. */
const MAX_WALKTHROUGH_BYTES = 128 * 1024 * 1024

async function isRecorded(target: ReviewTarget, outPath: string): Promise<boolean> {
  const rel = relative(target.repoDir, resolve(outPath))
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
  const revisions = await revisionsFor(target.repoDir)
  const { base, head } = target.revision ?? { base: { commit: "" }, head: { commit: "" } }
  // jj records every unignored file, this output included, in the working-copy
  // commit, so for a working copy only its parents say whether it was committed.
  const commits = target.mode !== "workspace"
    ? [base.commit, head.commit]
    : head.commit === ""
    ? [base.commit]
    : await revisions.parents(head.commit)
  for (const commit of commits) {
    if (commit && await revisions.fileAt(commit, rel.split(sep).join("/")) !== null) return true
  }
  return false
}

/**
 * The manifest of the walkthrough this run is about to replace, when it is an
 * earlier reading of the same change.
 *
 * A walkthrough committed to the repository is ignored. Its author could list
 * their own new edits as already read, and a reader would skip them.
 *
 * So is one for another target, or one whose head is this change's base: that
 * change is finished, and this one follows it. Anything unreadable means there
 * is no earlier reading.
 *
 * @since 1.0.0
 * @category constructors
 */
export async function previousWalkthrough(target: ReviewTarget, outPath: string): Promise<ReviewManifest | null> {
  const { fs } = io()
  try {
    const linked = await runIo(fs.readLink(outPath)).then(() => true, () => false)
    if (linked || !await runIo(fs.exists(outPath))) return null
    if ((await runIo(fs.stat(outPath))).size > BigInt(MAX_WALKTHROUGH_BYTES)) return null
    const manifest = readManifest(await runIo(fs.readFileString(outPath)))
    if (manifest === null || manifest.mode !== target.mode || manifest.ref !== target.ref) return null
    const base = target.revision?.base.commit
    if (base && manifest.revision.head.commit === base) return null
    return await isRecorded(target, outPath) ? null : manifest
  } catch {
    return null
  }
}
