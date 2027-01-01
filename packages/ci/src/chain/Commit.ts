/**
 * Commit normalization and line succession: strict decoding, parent and order
 * invariants, merges, the declared suffix boundary and causal enrichment merge.
 *
 * @since 1.0.0
 */

import { compareText } from "./Math.ts"
import { Commit, decodeStrict } from "./ModelCore.ts"
import type { Commit as CommitType, EnrichmentInput } from "./ModelCore.ts"
import type { State } from "./ModelState.ts"

/**
 * Decode a commit strictly; an undeclared key anywhere (such as a third enrichment channel) fails.
 *
 * @category commits
 * @since 1.0.0
 * @throws {never}
 */
export const decodeCommit = decodeStrict(Commit)

/**
 * Why `commit` cannot be the next accepted step of `state`, or `null` when it can.
 *
 * A merge keeps every parent and is accepted when its first parent is the
 * cursor. The first commit of a line may name parents the line never saw: they
 * become the declared, unproved suffix boundary.
 *
 * @category commits
 * @since 1.0.0
 * @throws {never}
 */
export const successionRefusal = (state: State, commit: CommitType): string | null => {
  if (new Set(commit.parents).size !== commit.parents.length) return "duplicate_parent"
  if (commit.parents.includes(commit.oid)) return "self_parent"
  if (state.spine.some((entry) => entry.oid === commit.oid)) return "duplicate_commit"
  if (state.cursor === null) return null
  // The cursor and the order are set together.
  if (commit.order <= state.order!) return "out_of_order"
  if (commit.parents[0] !== state.cursor) return "not_first_parent_successor"
  return null
}

/**
 * The suffix boundary after accepting `commit`: declared once, by the first commit of a line that has parents.
 *
 * @category commits
 * @since 1.0.0
 * @throws {never}
 */
export const boundaryAfter = (state: State, commit: CommitType): State["boundary"] =>
  state.cursor === null && state.boundary === null && commit.parents.length > 0
    ? { parents: [...commit.parents], order: commit.order }
    : state.boundary

/**
 * Index of `oid` on the accepted spine, or `-1`.
 *
 * @category commits
 * @since 1.0.0
 * @throws {never}
 */
export const spineIndex = (state: State, oid: string): number => state.spine.findIndex((entry) => entry.oid === oid)

/**
 * Merge a commit's enrichment into the line's causal enrichment log (deduplicated, ordered by `asOfOrder`).
 *
 * @category commits
 * @since 1.0.0
 * @throws {never}
 */
export const mergeEnrichment = (
  log: State["enrichment"],
  input: EnrichmentInput | undefined
): State["enrichment"] => {
  if (input === undefined) return log
  const hints = new Map(log.userHints.map((hint) => [hint.id, hint]))
  for (const hint of input.userHints ?? []) if (!hints.has(hint.id)) hints.set(hint.id, hint)
  const contextKey = (context: State["enrichment"]["externalContext"][number]) =>
    `${context.asOfOrder}\u0000${context.sourceId}\u0000${context.dataDigest}`
  const contexts = new Map(log.externalContext.map((context) => [contextKey(context), context]))
  if (input.externalContext !== undefined) contexts.set(contextKey(input.externalContext), input.externalContext)
  return {
    userHints: [...hints.values()].sort((a, b) => a.asOfOrder - b.asOfOrder || compareText(a.id, b.id)),
    externalContext: [...contexts.entries()]
      .sort(([keyA, a], [keyB, b]) => a.asOfOrder - b.asOfOrder || compareText(keyA, keyB))
      .map(([, context]) => context)
  }
}
