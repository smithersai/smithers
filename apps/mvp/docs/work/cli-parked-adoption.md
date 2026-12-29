---
title: Verify CLI adoption against a real parked run
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/smithers/test/CliWave8A.fuzz.test.ts
---

A completed run with two SQLite rows rewritten as suspended can disagree
with its journal. It could also pass when both attempts to resume failed.

Park the fixture on a human task. Reopen the durable host with changed
source and check the execution digest after each resume. Only the explicit
adoption should change it. Check that a second cancellation reports the
same terminal run.

Run the six cases in `test/CliWave8A.fuzz.test.ts` under the CLI Vitest
configuration. Keep the eight second bound on each transition.
