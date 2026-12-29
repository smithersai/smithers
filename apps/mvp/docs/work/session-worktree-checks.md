---
title: Read the session journal and verify unsupported overlay cleanup
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../apps/tui/e2e/tui-turns.test.ts
  - ../../../../packages/smithers/test/WorktreesGuide.test.ts
---

The TUI writes an empty open-session marker beside its journal. Select the
journal, require a persisted shell record under the original deadline and
still parse every line. On a host that refuses an overlay, verify the exact
refusal and check for a leftover directory, worktree registration and branch.
