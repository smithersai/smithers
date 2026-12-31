---
title: Require a resolved database file before opening a publication winner
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/flows/platform-node/src/internal/DatabasePublication.ts
  - packages/smithers/flows/platform-node/test/DatabasePublication.test.ts
  - packages/smithers/flows/platform-bun/test/BunRuntime.test.ts
---

Exercise a host where existence reports a directory entry even when
the link target is absent. Require the initial open and the losing
publication to verify a file before the SQLite adapter can create it.

Both visible-link cases opened the missing target before this change.
All 18 Node publication checks passed afterward, including the refusal
case and the two-creator race. DatabasePublication reached 100 percent
on all four coverage measures. All seven Bun artifact and runtime
cases passed. The focused typecheck passed. Package-wide coverage
still fails on the Node subset. Native Windows confirmation is pending.
