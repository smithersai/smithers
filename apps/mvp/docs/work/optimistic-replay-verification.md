---
title: Optimistic queue replay verification
status: done
area: sdk
owner: codex-formal-replay
updated: 2026-12-27
links:
  - ../../../../packages/smithers/app-state/test/DifferentialFuzz.test.ts
  - ../../../../lean/smithers-state/SmithersState/Machine.lean
---

Prove that optimistic replay preserves a well-formed plan tree and that
splitting the queue preserves the final state and decision order. Check the
same laws in the TypeScript reducer over seeded traces with accepted and
refused commands.
