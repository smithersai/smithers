---
title: Bound retries for migration checks
status: done
owner: Codex
area: CI
updated: 2026-12-27
links:
  - packages/smithers/migrate/PACKAGE.ts
  - packages/smithers/migrate/vitest.config.ts
  - packages/repo-targets/contracts/ci-inventory.test.mjs
---

In [Linux shard 5](https://github.com/smithersai/smithers/actions/runs/52162770244/job/161299586687),
migration spent 1,206 seconds on a failed confined attempt before running all
67 files again. The target took 2,269 seconds. The receipt records the time
spent on the discarded attempt but does not identify the cause.

Use the existing Smithers Vitest file units so a failed attempt retries only
its unit. Keep the legacy projects as scanner inputs. Preserve the merged
coverage gate, the test timeouts and the native filesystem checks.

The CI plan now assigns the same 67 files to 21 units in the measured
checkout. The planner groups files when it cannot narrow their inputs.
For a change to `test/Jsonc.test.ts`, the file selector retained 48 files,
including all 43 with incomplete dependency information. A separate
25-test comparison matched the statement, function and branch coverage
maps and hit sets across 48 source files.

The standalone unit runner also needs the absolute formatter cache path.
The key keeps the portable placeholder. Both workspace and external cache
directories have process-level regression coverage.

[The following Linux run](https://github.com/smithersai/smithers/actions/runs/52174020422/job/161335638600)
also exposed missing CI ownership for the history suites and a cancellation
race. The history and research suites now have required jobs. The CLI tests
check the run ID and cancelled status for a terminal receipt with exit 130,
or require an accepted receipt with exit zero. They still verify settlement.

Verify end-to-end duration on hosted Linux. Neither the smaller retry scope
nor the partial coverage comparison establishes a five-minute build.
