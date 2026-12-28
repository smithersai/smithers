import type { ReviewRevision, RevisionSide } from "../workflow/reviewRevisionSchema.ts"
import type { ChangedFile } from "./changedFileSchema.ts"
import { escapeHtml } from "./escapeHtml.ts"

/** The part of a commit id shown on the page; the full id is in the title and in everything copied. */
export const shortCommit = (commit: string): string => commit.slice(0, 10)

/**
 * The side a file's line numbers belong to: a deleted file is only in the
 * base, which for a jj merge is no single commit.
 */
export const sideOf = (revision: ReviewRevision, file: Pick<ChangedFile, "status">): RevisionSide =>
  file.status !== "deleted" ? revision.head : revision.merged === true ? { commit: "", url: "" } : revision.base

/** GitHub renders these as documents, where a line anchor does nothing, unless asked for the source. */
const RENDERED = /\.(?:md|mdx|markdown|rst|adoc|asciidoc|ipynb)$/i

/**
 * The page showing `path` at one side's commit, or `""` when no remote is
 * known to hold it.
 *
 * @since 1.0.0
 * @category constructors
 */
export function fileUrl(side: RevisionSide, path: string, startLine = 0, endLine = 0): string {
  if (side.url === "") return ""
  const lines = startLine > 0 ? `#L${startLine}${endLine > startLine ? `-L${endLine}` : ""}` : ""
  const plain = lines !== "" && RENDERED.test(path) ? "?plain=1" : ""
  return `${side.url}/${path.split("/").map(encodeURIComponent).join("/")}${plain}${lines}`
}

/**
 * One side's commit as the page prints it: a link where the commit can be
 * read, plain text where it cannot.
 *
 * @since 1.0.0
 * @category constructors
 */
export function commitHtml(side: RevisionSide, url: string, uncommitted: string, prefix = ""): string {
  if (side.commit === "") return `<span class="commit">${escapeHtml(uncommitted)}</span>`
  const id = `${prefix}<code>${escapeHtml(shortCommit(side.commit))}</code>`
  return url === ""
    ? `<span class="commit" title="${escapeHtml(side.commit)}">${id}</span>`
    : `<a class="commit" title="${escapeHtml(side.commit)}" href="${
      escapeHtml(url)
    }" target="_blank" rel="noopener noreferrer">${id}<span aria-hidden="true">\u2197</span></a>`
}
