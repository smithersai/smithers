---
title: Build the native recorder before testing replay
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/ci/PACKAGE.ts
  - packages/ci/tsconfig.test.json
  - packages/smithers/build/build-cli/PACKAGE.ts
  - packages/repo-targets/contracts/ci-inventory.test.mjs
  - packages/ci/test/replay/ResultActions.test.ts
  - packages/ci/test/replay/RunnerSoftware.test.ts
---

On a clean Linux runner strace alone cannot prove a cache hit. The
recorder guard has to see every file access. ResultActions and
RunnerSoftware expected reuse on a second run but executed every step
again because the guard was missing.

Require the build CLI's observe target for the CLI, native and replay
test partitions and the exclusive benchmark. The planner can now order
the native build on each independent runner. The CI inventory checks
the actual dependency objects so an unrelated build elsewhere in the
workspace cannot satisfy this contract.

The test-only TypeScript project needs the common packages directory
as its root because two tests import the target declarations. The
production compiler still emits from src. Declare the three files
loaded by those tests as inputs of their partition.

To verify reuse, start with a clean checkout and run the replay target.
Check the second-run hit counts and the required-artifact recheck. A
successful first run alone cannot demonstrate either property.
