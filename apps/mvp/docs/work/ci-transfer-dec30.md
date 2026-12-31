---
title: Export only after the detached worker reaches the interrupted action
status: done
owner: codex-dx
area: cli
updated: 2026-12-30
links:
  - packages/smithers/test/RunsTransfer.test.ts
  - packages/smithers/test/NativeCancelledModuleCleanup.test.ts
---

Verify the transfer after a real process death and keep both execution
ledgers exact. A successful snapshot taken during process startup cannot
show that an already completed action was replayed from its durable result.

The second action writes a marker immediately before the worker dies.
Wait for it before exporting. Retry only an active-run refusal within
the same budget and require that it left no bundle. All seven transfer
cases and three cancellation cases passed locally. This does not explain
the separate cancellation timeout on Linux.
