/** Lines joined into blocks for a compressor: what comes out is what went in, in far fewer pieces. */
import { Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { createGzip } from "node:zlib"
import { describe, expect, it } from "vitest"
import { inBlocks } from "../src/internal/LineBlocks.ts"

describe("lines joined into blocks", () => {
  it("hold every line in order, in one piece for each 64 Ki characters", () => {
    const lines = Array.from({ length: 20_000 }, (_, at) => `["node_modules/a/${at}.js","f:${"0".repeat(64)}"]\n`)
    const blocks = [...inBlocks(lines)]
    expect(blocks.join("")).toBe(lines.join(""))
    expect(blocks.length).toBe(Math.ceil(lines.join("").length / blocks[0]!.length))
    // Zlib is handed each piece on its own, so 20,000 of them cost 20,000 trips to its thread pool.
    expect(blocks.length).toBeLessThan(40)
    for (const block of blocks.slice(0, -1)) expect(block.length).toBeGreaterThanOrEqual(65_536)
  })

  it("compress to the bytes the lines compress to on their own, so a record keeps its digest", async () => {
    const lines = Array.from({ length: 5_000 }, (_, at) => `["src/${at}é.ts","f:${at.toString(16).repeat(9)}"]\n`)
    const zipped = (parts: Iterable<string>) => buffer(Readable.from(parts).pipe(createGzip()))
    expect((await zipped(inBlocks(lines))).equals(await zipped(lines))).toBe(true)
  })

  it("hold a long line whole, a few short ones together, and nothing of nothing", () => {
    const long = `${"x".repeat(200_000)}\n`
    expect([...inBlocks(["a\n", long, "b\n", "c\n"])]).toEqual([`a\n${long}`, "b\nc\n"])
    expect([...inBlocks([])]).toEqual([])
  })
})
