import { readFileSync } from "node:fs"
import { appendUploadChunk } from "../../src/internal/HttpProxyPolicy.ts"
import { check } from "./check.mjs"

const leanState = (state, chunks) =>
  `⟨${state.bytes}, ${state.rejected}, ${chunks.reduce((sum, c) => sum + c.byteLength, 0)}⟩`
let source = readFileSync(new URL("./Invariants.lean", import.meta.url), "utf8") + "\nopen HistoricalUpload\n"
let seed = 71133, checks = 0
const random = (n) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed % n
}
for (let trial = 0; trial < 24; trial++) {
  const state = { bytes: 0, rejected: false }, chunks = [], bound = random(80)
  for (let step = 0; step < 12; step++) {
    const before = leanState(state, chunks), previous = state.rejected, size = random(16)
    const overflow = appendUploadChunk(state, chunks, Buffer.alloc(size), bound)
    const after = leanState(state, chunks)
    source += `example : HistoricalUpload.append ${before} ${size} ${bound} = ${after} := by decide\n`
    source += `example : ((!${previous}) && ${state.rejected}) = ${overflow} := by decide\n`
    checks += 2
  }
}
check(source, checks, 6)
