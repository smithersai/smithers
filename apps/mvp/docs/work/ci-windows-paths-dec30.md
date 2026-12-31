---
title: Use native paths in the offline rig, coverage fixture and quickstart
status: done
area: build
owner: codex-dx
updated: 2026-12-30
links:
  - packages/smithers/agent/harness/benchmarks/swebench/fixtures/check-env-names.mjs
  - packages/smithers/flows/test/vitestCoveragePaths.test.ts
  - packages/smithers/flows/examples/quickstart.vibe
---

Require the exact top-level run script, measure the coverage report from
the same checkout Windows gives Vitest, and keep the read grant rooted
at the workspace using the host's path separator.

The executable example and guide now use the same path service for
the workspace grant and the files it covers. The quickstart and four
coverage-path cases passed locally, including the negative thresholds.
The offline checker found all eight exports across 36 scripts.
