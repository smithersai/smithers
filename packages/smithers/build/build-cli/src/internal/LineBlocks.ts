/**
 * Lines of text, joined into blocks before they go through a compressor.
 *
 * @since 1.0.0
 */

/** The size of a block, in characters. */
const blockCharacters = 65_536

/**
 * Joins lines into blocks of at least 64 Ki characters, and a last one with
 * the rest. A stream that is given one line at a time hands each to zlib's
 * thread pool on its own, and waits for it: a record of 20,000 paths took
 * five times as long to write so. The compressed bytes are the same.
 *
 * @category storing
 * @since 1.0.0
 */
export function* inBlocks(lines: Iterable<string>): Generator<string> {
  let block = ""
  for (const line of lines) {
    block += line
    if (block.length < blockCharacters) continue
    yield block
    block = ""
  }
  if (block !== "") yield block
}
