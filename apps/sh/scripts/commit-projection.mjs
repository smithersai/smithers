import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { projectCommits } from "../worker/CommitProjection.ts"

// The original HubCore scan doubles as an independent reference for the benchmark.
function scan(local, receipts) {
  const commits = [...local]
  for (const commit of receipts) {
    const existing = commits.findIndex(entry => entry.sha === commit.sha)
    if (existing < 0) commits.push(commit)
    else commits[existing] = commit
  }
  return commits
}

const history = (count, offset, source) => Array.from({ length: count }, (_, i) => ({
  sha: createHash("sha256").update(String(i + offset)).digest("hex").slice(0, 40),
  message: source + i, author: "dev", branch: "topic", timestamp: i,
}))

function measure(name, local, receipts, batch) {
  const expected = scan(local, receipts)
  assert.deepEqual(projectCommits(local, receipts), expected)
  const samples = new Map([[scan, []], [projectCommits, []]])
  for (let round = 0; round < 26; round++) {
    for (const merge of round % 2 ? [scan, projectCommits] : [projectCommits, scan]) {
      let result
      const start = performance.now()
      for (let i = 0; i < batch; i++) result = merge(local, receipts)
      const elapsed = (performance.now() - start) / batch
      assert.deepEqual(result, expected)
      if (round >= 5) samples.get(merge).push(elapsed)
    }
  }
  for (const [merge, times] of samples) {
    times.sort((a, b) => a - b)
    const quantile = p => times[Math.ceil(p * times.length) - 1]
    console.log(JSON.stringify({
      name, method: merge.name, batch, samples: times.length, node: process.version, arch: process.arch,
      p25Ms: quantile(.25), medianMs: quantile(.5), p75Ms: quantile(.75),
    }))
  }
}

measure("small", history(4, 0, "local"), history(4, 2, "storage"), 5000)
measure("fresh", [], history(2000, 0, "storage"), 1)
measure("mixed", history(2000, 0, "local"), history(2000, 1000, "storage").reverse(), 1)
