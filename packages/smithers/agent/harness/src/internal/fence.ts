/**
 * The fenced cell blocks of a model reply, read consistently for settled
 * replies (`Cell.extract`), streaming replies (`DoneText.project`), and the
 * prose around cells (`Supervisor.prose`).
 *
 * @since 1.0.0-rc.16
 */

// An opener that ends the reply without a newline is still an open block.
const fenced =
  /^```(?<info>[^\n`]*)(?:\r?\n|(?![\s\S]))(?<body>[\s\S]*?)(?:\n?(?<close>^```[ \t]*(?=\r?$))|(?![\s\S]))/gm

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
 * in reply order. Blocks with any other info string are skipped.
 *
 * @since 1.0.0-rc.16
 * @private
 */
export const cellBlocks = (text: string): ReadonlyArray<Block> => {
  const blocks: Array<Block> = []
  for (const match of text.matchAll(fenced)) {
    /* v8 ignore next -- `info` is a mandatory group of `fenced`, outside any alternation or quantifier, so it participates in every match; the default only discharges the optional type TypeScript gives `RegExpMatchArray.groups` */
    const tokens = tokensOf(match.groups?.info ?? "")
    const language = languageOf(tokens)
    if (language === undefined) continue
    /* v8 ignore next -- `body` is likewise mandatory in `fenced`; a match that reached here already produced `info`, so `groups` is present and carries both */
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
