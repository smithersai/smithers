import { fenceFor } from "../text/fenceFor.ts"
import type { ReviewRunOutput } from "../workflow/reviewRunOutputSchema.ts"

type ReviewComment = ReviewRunOutput["comments"][number]

const fenced = (label: string, code: string) => {
  const fence = fenceFor(code)
  return [label, "", fence, code.replace(/\n$/, ""), fence, ""]
}

/** One line of inline code. A path may hold a backtick or a line break, and must not end the span early. */
const codeSpan = (text: string) => {
  const line = text.replace(/\p{Cc}/gu, " ")
  const longest = Math.max(0, ...[...line.matchAll(/`+/g)].map((run) => run[0].length))
  const ticks = "`".repeat(longest + 1)
  const pad = line.startsWith("`") || line.endsWith("`") ? " " : ""
  return `${ticks}${pad}${line}${pad}${ticks}`
}

/** `path:12-14`, the form the narrator cites and editors open. */
const location = (comment: ReviewComment) =>
  comment.startLine <= 0
    ? comment.path
    : `${comment.path}:${comment.startLine}${comment.endLine > comment.startLine ? `-${comment.endLine}` : ""}`

/**
 * One finding as Markdown a person can hand to a coding agent. It names the
 * commit the line numbers belong to, because the agent may read a newer one.
 *
 * @since 1.0.0
 * @category constructors
 */
export function findingMarkdown(comment: ReviewComment, readAt: string): string {
  return [
    `### ${comment.severity} · ${comment.category} · ${comment.confidence}`,
    "",
    `${codeSpan(location(comment))} in ${readAt}`,
    "",
    comment.content.trim(),
    "",
    ...(comment.existingCode ? fenced("Existing code:", comment.existingCode) : []),
    ...(comment.suggestionCode ? fenced("Suggested code:", comment.suggestionCode) : [])
  ].join("\n").trimEnd()
}

/**
 * Every finding, for one paste.
 *
 * @since 1.0.0
 * @category constructors
 */
export function findingsMarkdown(comments: Array<ReviewComment>, readAt: (comment: ReviewComment) => string): string {
  return [
    "Check each review finding against the code before changing anything. Line numbers belong to the commit named with the finding, so find the code again if the file has moved on.",
    ...comments.map((comment) => findingMarkdown(comment, readAt(comment)))
  ].join("\n\n")
}
