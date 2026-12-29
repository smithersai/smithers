/**
 * What to run next when the change set is empty, as text and the inputs
 * it names. A clean working copy is an ordinary first run, not a mistake.
 *
 * @since 1.0.0
 * @category constructors
 */
export function nothingToReview(mode: string, code: (json: string) => string = (json) => json): string {
  return mode === "workspace"
    ? `The working copy has no changes. To review the last commit instead, pass ${code(`{"commit":"HEAD"}`)}, or ${
      code(`{"commit":"@-"}`)
    } in a jj repository. To review a branch, pass ${code(`{"from":"main","to":"my-branch"}`)}.`
    : mode === "commit"
    ? "This commit changes no files."
    : `The two revisions hold the same files. Check ${code("from")} and ${code("to")}.`
}
