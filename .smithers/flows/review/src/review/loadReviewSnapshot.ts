import { loadDiffs } from "../git/loadDiffs.ts"
import { revisionsFor } from "../git/revisions.ts"
import { githubFilesUrl } from "../github/githubRepository.ts"
import { normalizeOpenCodeReviewInput } from "../workflow/normalizeOpenCodeReviewInput.ts"
import type { OpenCodeReviewInput } from "../workflow/openCodeReviewInputSchema.ts"
import { reasonOf } from "../workflow/reviewFailureSchema.ts"
import type { ReviewRevision, RevisionSide } from "../workflow/reviewRevisionSchema.ts"
import { buildFileFilter } from "./buildFileFilter.ts"
import { resolveReviewTarget } from "./resolveReviewTarget.ts"
import { reviewMode } from "./reviewMode.ts"
import { reviewOwnPaths } from "./reviewOwnPaths.ts"
import type { ReviewSnapshot } from "./reviewSnapshot.ts"

// A branch name read twice can name two commits. Pinning the endpoints once
// keeps the fork point, the diff itself and any later read on the same revisions.
async function pinRevisions(repoDir: string, input: OpenCodeReviewInput): Promise<OpenCodeReviewInput> {
  const revisions = await revisionsFor(repoDir)
  const pin = async (rev: string) => {
    try {
      return await revisions.pin(rev)
    } catch (cause) {
      throw new Error(`${rev} does not name a commit: ${reasonOf(cause)}`, { cause })
    }
  }
  const mode = reviewMode(input)
  if (mode === "commit") return { ...input, commit: await pin(input.commit.trim()) }
  if (mode === "range") return { ...input, from: await pin(input.from.trim()), to: await pin(input.to.trim()) }
  return input
}

/**
 * The two commits the diff is read between. `recorded` is the commit a jj
 * working copy was just recorded as; a Git working copy has none, so its head
 * stays empty.
 */
async function readRevision(
  repoDir: string,
  input: OpenCodeReviewInput,
  recorded: string | null
): Promise<ReviewRevision> {
  const revisions = await revisionsFor(repoDir)
  const side = async (commit: string | null): Promise<RevisionSide> => {
    // jj puts an all-zero root commit, which no remote holds, before the first real one.
    if (commit === null || /^0+$/.test(commit)) return { commit: "", url: "" }
    // Only a link is lost when a remote cannot be asked; the review still names the commit.
    const repository = await revisions.publishedIn(commit).catch(() => undefined)
    return { commit, url: repository === undefined ? "" : githubFilesUrl(repository, commit) }
  }
  const mode = reviewMode(input)
  if (mode === "range") {
    return { base: await side(await revisions.forkPoint(input.from, input.to)), head: await side(input.to) }
  }
  const head = mode === "commit" ? input.commit : recorded
  if (head !== null) {
    const [parent = null, ...others] = await revisions.parents(head)
    const revision = { base: await side(parent), head: await side(head) }
    // Git reads a merge against its first parent, so there the base is exact.
    return others.length > 0 && revisions.mergesParents ? { ...revision, merged: true } : revision
  }
  // A repository with no commit yet has no HEAD to name.
  return { base: await side(await revisions.pin("HEAD").catch(() => null)), head: await side(null) }
}

/**
 * Resolves the target, pins its revisions, and reads every diff once.
 *
 * `outputs` names the walkthrough and database paths the run writes, so the
 * snapshot leaves them out when they lie inside the repository.
 *
 * @since 1.0.0
 * @category constructors
 */
export async function loadReviewSnapshot(
  input: OpenCodeReviewInput,
  outputs: { out: string; db: string } = { out: "", db: "" }
): Promise<ReviewSnapshot> {
  const normalized = normalizeOpenCodeReviewInput(input)
  const target = await resolveReviewTarget(normalized)
  const pinned = await pinRevisions(target.repoDir, normalized)
  const recorded = reviewMode(pinned) === "workspace"
    ? await (await revisionsFor(target.repoDir)).workingCopy()
    : null
  const { filter, warnings } = await buildFileFilter(target.repoDir, pinned)
  return {
    input: pinned,
    target: { ...target, revision: await readRevision(target.repoDir, pinned, recorded) },
    filter,
    warnings,
    diffs: await loadDiffs(target.repoDir, pinned, reviewOwnPaths(target.repoDir, outputs), recorded)
  }
}
