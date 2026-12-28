---
title: Name unresolved actions before suggesting a retry
status: done
area: agent
owner: codex-recovery
updated: 2026-12-27
links:
  - packages/smithers/agent/src/internal/RetryStep.ts
  - packages/smithers/agent/test/RetryStep.test.ts
  - packages/smithers/test/RunsRetryCli.test.ts
---

Follow up on [#5474](https://github.com/smithersai/smithers/issues/5474).
A bare retry after cancellation points the operator to a step even when no
step is safe to retry. The agent now checks every action before selecting a
step. The refusal names all unresolved actions, including unnamed nodes.
Fully settled runs keep their regular retry and explicit replay behavior.

The new selector regression reproduced the misleading suggestion, then all
12 cases passed. The SQLite CLI and installed-consumer fixtures check each
retry route and count external writes. Verify the packed CLI separately.
