---
title: Preserve native paths in migration evidence
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/migrate/test/MigrateApplyAndAst.fuzz.test.ts
  - packages/smithers/migrate/src/flow/Checkpoint.ts
---

Reproduce the Windows link assertion from seed 20261125 and compare the
checkpoint with an independent digest of the exact target text.

The lock worker now identifies the native basename and the lock test also
checks acquisition through a directory alias. The run-state fixture compares
both the literal spelling and the real external database. Capability probes
check allowed siblings as well as denials on native paths. The facade
generator invokes the workspace dprint entry point through Node.

A cold checkpoint import after Lock loaded 283 modules on this checkout,
down from 1,040. All 68 migration test files passed on macOS with Node
26.15.1. The suite passed 1,192 tests and skipped 12 conditional cases.
Statements reached 97.38%, branches 91.72%, functions 97.54% and lines
98.88%. The real jj checkpoint, lock, generator, and seed 20261125 ran.
The test typecheck and Checkpoint lint passed. Native Windows CI is pending.
