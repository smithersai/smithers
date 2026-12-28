---
title: Measure execution time behind repeated CI keys
status: done
area: ci
owner: codex-release
updated: 2026-12-26
links:
  - .smithers/flows/evidence/state/WorkspaceResults.ts
  - .smithers/flows/evidence/state/CLI.md
---

Matching thousands of short source groups can obscure a handful of long
jobs. Compare measured execution times and strict deadline misses across
two verified attempts. Keep cache hits separate from observed matches.

Opt into the timing comparison by giving compareWorkspaceKeys a budget
in milliseconds. Each execution contributes its own time once, including
failures. Identical keys with ambiguous prior results and per-row storage
refusals stay out of the successful match count. A deadline miss uses
unrounded milliseconds. Counts do not predict savings.

Verified 131 reader and CLI tests and 40 timed cases. All 187 selected
Smithers targets passed. Replayed two consecutive sets of nine hosted
workspace shards. Of 20 executions at or above five minutes in the later
sample, 18 had changed keys and one qualified as a successful match.
