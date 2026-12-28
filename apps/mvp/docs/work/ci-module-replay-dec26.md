---
title: Diagnose host restart and module replay deadlines
status: done
area: ci
owner: codex-release
updated: 2026-12-26
links:
  - packages/smithers/test/CodeDriftLiveHost.test.ts
  - https://github.com/smithersai/smithers/actions/runs/52039390494/job/160906988551
---

The hosted restart case timed out at 60 seconds. Its ordinary progress
logs were missing from the failed job. Exercise the two real hosts and
preserve evidence of the last completed step on failure. Keep all checks
for code adoption, replay after restart and exactly two completed steps.

Pass Vitest's abort signal to both scoped host runs. Attach a timeline
of fixture operations and elapsed milliseconds to the failure summary.
The timeline distinguishes replay of the adopted module from replay
of the newly planned module. It contains no command output or run IDs.

In a disposable copy, park the first replay on Effect.never, use a
ten-second test deadline and write an external marker after cleanup.
On macOS the original timed out with no cleanup marker or progress in
the final error. With cancellation propagation, the same failure reached
cleanup and the GitHub annotation identified the adopted module resume.
The checked-in test still uses the original 60 seconds.

All 25 related cases passed on macOS and on Linux arm64. With V8 coverage
and six workers, six concurrent copies of the restart case took 9.70 to
10.37 seconds each on four Linux CPUs. The focused selection does not
satisfy whole-package coverage. The original hosted stall remains
unexplained. Check the failure timeline if it recurs.
