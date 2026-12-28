import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"
import * as Fs from "../../src/SafeFs.ts"
import { buffers, hotIndex } from "./costs.mjs"
import { workspace } from "./discovery.mjs"

test("digest buffers fit the file and one EOF byte up to the chunk limit", async (t) => {
  const { sizes, observed } = await buffers(0)
  const bytes = observed.reduce((a, b) => a + b, 0)
  assert.ok(bytes <= sizes.reduce((a, b) => a + b + 1, 0))
  t.diagnostic(JSON.stringify({ files: sizes.length, initialBufferBytes: bytes }))
})
test("settled batches check each path and its parent once, then see the next edit", async (t) => {
  const traces = await hotIndex()
  const totals = [0, 0]
  traces.forEach((row, i) => totals[i % 2] += row[2])
  assert.deepEqual(totals, [48, 6])
  t.diagnostic(JSON.stringify({ batches: traces.length / 2, fileChecks: totals[0], directoryResolutions: totals[1] }))
})
test("a failed open does not occupy the invocation cache", () =>
  workspace(async (root, write) => {
    const file = join(root, "retry")
    await write("retry", "contents")
    let attempts = 0
    const io = {
      ...Fs.defaultIo,
      open: async (path) => {
        if (++attempts === 1) throw new Error("transient read")
        return Fs.defaultIo.open(path)
      }
    }
    const options = { root, io, digests: Fs.makeDigestIndex() }
    await assert.rejects(Fs.digestFile(file, options), /transient read/)
    const expected = createHash("sha256").update("contents").digest("hex")
    for (let i = 0; i < 2; i++) assert.equal(await Fs.digestFile(file, options), expected)
    assert.equal(attempts, 2)
  }))
test("repeated lookups issue no additional stats or opens", async () => {
  const { requests } = await buffers()
  assert.equal(requests.length, 512)
})
