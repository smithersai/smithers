---
title: Exercise native modes and actual host shells in std
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/agent/std/test/Preserve.test.ts
  - packages/smithers/agent/std/test/StdWave7Deep.fuzz.test.ts
  - packages/smithers/agent/std/test/StdWave10Deep.fuzz.test.ts
---

Prove the mode on each source and destination. Keep the original fuzz
budgets, seeds and timeouts. Run native paths through the host layer
and send commands in the syntax the receiving shell understands.

All 76 cases in Preserve, TestRun and the two fuzz suites passed on
macOS with zero skips. This includes real duplicate-name reporting,
now also enabled for Windows. The 49 graph checks passed with no edge
changes. Package-wide coverage remains enforced and fails on this
subset. The Windows runner still needs to confirm read-only moves
and shell handling.
