---
title: Make interrupted local runs and unresolved writes visible
area: flows
owner: codex-recovery
status: done
updated: 2026-12-27
links:
  - packages/smithers/src/cli/RunActivity.ts
  - packages/smithers/agent/src/internal/RetryStep.ts
  - packages/smithers/test/RunsRetryCli.test.ts
  - ../decisions/cli-interrupted-writes.md
---

The SQLite regression kills a foreground worker after an unkeyed write.
On the original CLI, a second resume suggested starting over and retry from
Prepare wrote a second line. The fix keeps one line, flags the recorded
worker's exit, and preserves the engine's refusal through fresh processes.

Verified with the source CLI in Cloudflare. All seven retry cases and the
large persisted history test passed. The agent, engine store and CLI type
checks passed. Reviewed the additive recovery diagnostic and the CLI's
internal history and listing declarations against the release baseline.
The stored defect and journal formats are unchanged.
