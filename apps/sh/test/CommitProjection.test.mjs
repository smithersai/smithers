import assert from "node:assert/strict"
import { projectCommits } from "../worker/CommitProjection.ts"

// Run in the app suite or directly with Node in a dependency-free checkout.
const { test } = process.env.VITEST ? await import("vitest") : await import("node:test")

const history = (ids, author) => Object.freeze([...ids].map((sha, i) => Object.freeze({
  sha, message: author + i, author, branch: "topic", timestamp: i,
})))

test("empty projections preserve local order without sharing the array", () => {
  const local = history("aba", "local")
  const result = projectCommits(local, [])
  assert.notEqual(result, local)
  assert.deepEqual(result, local)
  assert.deepEqual(projectCommits([], []), [])
})

test("only the first local match is refreshed and repeated receipts keep their original slot", () => {
  const local = history("aba", "local")
  const receipts = history("caca", "storage")
  assert.deepEqual(projectCommits(local, receipts), [receipts[3], local[1], local[2], receipts[2]])
  const more = history("cacadc", "storage")
  assert.deepEqual(projectCommits(local, more), [more[3], local[1], local[2], more[5], more[4]])
})

test("small and indexed projections agree with a sequential merge across the batch boundary", () => {
  for (const ids of ["", "a", "baa", "aabcc", "fedcba"]) {
    const local = history(ids, "local")
    const expected = [...local]
    const receipts = history("dabedacffbe", "storage")
    for (const [i, receipt] of receipts.entries()) {
      const first = expected.findIndex(commit => commit.sha === receipt.sha)
      expected[first < 0 ? expected.length : first] = receipt
      assert.deepEqual(projectCommits(local, receipts.slice(0, i + 1)), expected)
    }
  }
})

test("a fresh history takes a linear number of SHA reads", () => {
  let reads = 0
  const receipts = Array.from({ length: 256 }, (_, index) => ({
    get sha() { reads++; return String(index) },
    message: "commit " + index, author: "dev", branch: "topic", timestamp: index,
  }))
  const merged = projectCommits([], receipts)
  assert.ok(reads <= receipts.length * 4, `read ${reads} SHAs for ${receipts.length} receipts`)
  assert.deepEqual(merged, receipts)
})
