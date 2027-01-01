---
title: Declare the Windows access fixture for the agent test compiler
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/smithers/agent/PACKAGE.ts
  - packages/repo-targets/contracts/typecheck-inputs.test.mjs
---

Memory.test.ts imports the Windows access helper. Both the compiler and
the test runner need its declaration in their input closure. The runner
also needs the executable module.

Reproduced the missing declaration on main. Regenerated the workspace
index and ran all 25 test-wiring and compiler-input cases successfully.
Tracked hygiene and package formatting passed.
