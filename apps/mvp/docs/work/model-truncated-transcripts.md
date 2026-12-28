---
title: Document partial tool calls in truncated model messages
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links:
  - ../../../../packages/smithers/agent/model/src/ModelEvent.ts
  - ../../../../packages/smithers/agent/model/test/ModelEvent.test.ts
  - ../../../../.smithers/flows/release/check-api-baseline.mjs
---

The settledMessage reference now describes the partial arguments preserved
after an abort, an output limit or provider filtering. New tests replay both
truncation reasons and check the exact argument text.

The release checker reproduced the previous ModelEvent and ModelRequest
declaration fingerprints with VibeLang and the workspace Effect patch.
Only the settledMessage comment changed in the emitted declaration. The
export map and ModelRequest declaration stayed identical. The checker
regenerated and verified the two declarations in isolation. All 21 ModelEvent
tests and five focused baseline tests passed. The full workspace check runs
in CI.
