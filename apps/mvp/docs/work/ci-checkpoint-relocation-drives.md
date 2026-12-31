---
title: Resolve checkpoint working directories relative to the native worktree
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/agent/std/src/Relocate.ts
  - packages/smithers/agent/std/test/Relocate.test.ts
  - packages/smithers/agent/std/test/CheckpointsContainer.test.ts
---

A Windows checkout already includes its drive. Verify real Git root
spelling and strip only the declared workspace prefix. Keep nested
working directories, refusals and all checkout cleanup checks.

Four new regressions failed before the fix, including the exact repeated
drive path. The native dialect now follows the selected workspace.
The real Git fixture also finds the script inside the current deadline
wrapper and checks its working directory with a literal prefix.

All 126 cases across six suites passed locally. The coverage summary
records 100 percent for all four measures in Relocate, Checkpoints and
GitWorktree. The full package thresholds still fail for this subset.
The focused typecheck and formatting passed. Windows CI remains pending.
