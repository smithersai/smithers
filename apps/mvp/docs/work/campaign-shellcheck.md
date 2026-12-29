---
title: Treat reliability test names as file paths
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - .github/workflows/reliability.yml
  - packages/repo-targets/contracts/reliability-workflow.test.mjs
---

Use `./*.test.mjs` for the coverage campaign. The relative prefix keeps a
test file whose name begins with a dash from becoming a Node option. The
contract checks the full argument before the five LCOV source checks.

Run `actionlint -shellcheck "$(command -v shellcheck)" .github/workflows/*.yml`
on a host with ShellCheck installed. Without ShellCheck the local command
misses SC2035, which stops every hosted workspace shard before it runs.
