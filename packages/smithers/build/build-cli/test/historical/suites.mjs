// The Lean runner and the repository reachability check share this exact list.
// The runner also checks the directory so a new suite can never go unnoticed.
export const historicalTests = Object.freeze([
  "benchmarks.node.test.mjs",
  "bridge.node.test.mjs",
  "diagnostics.node.test.mjs",
  "economics.node.test.mjs",
  "environment.node.test.mjs",
  "historical-replay.node.test.mjs",
  "markdown.node.test.mjs",
  "mutation.node.test.mjs",
  "operation-group.node.test.mjs",
  "output.node.test.mjs",
  "pathspec.node.test.mjs",
  "scheduling.node.test.mjs",
  "transport.node.test.mjs"
])
