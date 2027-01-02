/**
 * The fenced cell blocks of a model reply, read consistently for settled
 * replies (`Cell.extract`), streaming replies (`DoneText.project`), and the
 * prose around cells (`Supervisor.prose`).
 *
 * @since 1.0.0-rc.16
 */

// Up to three spaces may indent an opener or a closer, as for the quotes below.
// An opener that ends the reply without a newline is still an open block.
const tripleFence =
  /^ {0,3}```(?<info>[^\n`]*)(?:\r?\n|(?![\s\S]))(?<body>[\s\S]*?)(?:\n?(?<close>^ {0,3}```[ \t]*(?=\r?$))|(?![\s\S]))/m

// A longer backtick fence or a tilde fence quotes Markdown. Each is matched
// whole, through a closer of its own kind at least as long as its opener or the
// end of the reply, so a fence inside it is never read as a block.
const tickQuote = /^ {0,3}(?<ticks>`{4,})[^\n`]*$[\s\S]*?(?:^ {0,3}\k<ticks>`*[ \t]*$|(?![\s\S]))/m
const tildeQuote = /^ {0,3}(?<tildes>~{3,})[^\n]*$[\s\S]*?(?:^ {0,3}\k<tildes>~*[ \t]*$|(?![\s\S]))/m

const fenced = new RegExp([tripleFence, tickQuote, tildeQuote].map((part) => part.source).join("|"), "gm")

const tokensOf = (info: string): ReadonlySet<string> =>
  new Set(info.trim().toLowerCase().split(/\s+/).filter((token) => token.length > 0))

const languageOf = (tokens: ReadonlySet<string>): "javascript" | "typescript" | undefined => {
  if (tokens.has("ts") || tokens.has("typescript")) return "typescript"
  if (tokens.has("cell") || tokens.has("js") || tokens.has("javascript")) return "javascript"
  return undefined
}

/**
 * One fenced block tagged as a cell.
 *
 * @since 1.0.0-rc.16
 * @private
 */
export interface Block {
  readonly language: "javascript" | "typescript"
  /** True when the info string names `cell`, not only a language. */
  readonly explicit: boolean
  readonly body: string
  readonly start: number
  readonly end: number
  /** False for a block the reply ended inside: only the last block can be open. */
  readonly closed: boolean
}

/**
 * Every fenced block tagged `cell`, `js`, `javascript`, `ts` or `typescript`,
 * in reply order. Blocks with any other info string are skipped, and so is
 * everything quoted inside a longer backtick fence or a tilde fence.
 *
 * @since 1.0.0-rc.16
 * @private
 */
export const cellBlocks = (text: string): ReadonlyArray<Block> => {
  const blocks: Array<Block> = []
  for (const match of text.matchAll(fenced)) {
    // A Markdown quote has no `info` group, so it is skipped like an untagged fence.
    const tokens = tokensOf(match.groups?.info ?? "")
    const language = languageOf(tokens)
    if (language === undefined) continue
    /* v8 ignore next -- only `tripleFence` produces a tagged `info`, and `body` is mandatory there, so a match that reached here carries both */
    const body = match.groups?.body ?? ""
    blocks.push({
      language,
      explicit: tokens.has("cell"),
      body,
      start: match.index,
      end: match.index + match[0].length,
      closed: match.groups?.close !== undefined
    })
  }
  return blocks
}

/**
 * The reply reduced to its blocks tagged `cell`, or the reply unchanged when it
 * has none. An open block is kept whatever its tag, so a truncated reply is
 * still refused.
 *
 * @since 1.0.0-rc.16
 * @private
 */
export const preferExplicitCells = (text: string): string => {
  const blocks = cellBlocks(text)
  if (!blocks.some((block) => block.explicit)) return text
  return blocks
    .filter((block) => block.explicit || !block.closed)
    .map((block) => text.slice(block.start, block.end))
    .join("\n")
}

/**
 * The reply around its cells, preserving every other fenced block verbatim.
 *
 * @since 0.1.0
 * @private
 */
export const stripCells = (text: string): string => {
  const parts: Array<string> = []
  let offset = 0
  for (const block of cellBlocks(text)) {
    parts.push(text.slice(offset, block.start))
    offset = block.end
  }
  parts.push(text.slice(offset))
  return parts.join("")
}
