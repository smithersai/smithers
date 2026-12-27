---
title: Verify process death on cross-host recovery
status: done
area: build
owner: codex-release
updated: 2026-12-26
links:
  - packages/smithers/flows/engine-store/test/CompensableSnapshotRestart.test.ts
  - packages/smithers/flows/engine-store/test/CrossHostRecovery.test.ts
  - packages/smithers/flows/engine-store/test/fixtures/placed-caller-engine.ts
  - packages/smithers/flows/engine-store/test/fixtures/remote-ceiling-engine.ts
---

Measure the two real crash and restart cases on both SQL backends.
Keep the caller and server on separate host identities with separate
journals. A restart on the same host must verify the old PID is gone.
Retain all crash, checkpoint, single-write and recovery assertions.

The old fixtures used a PID in each host ID and declared every previous
owner dead. After a restart the run store saw a foreign host, so it could
only take over once the lease expired. The two roles now retain distinct
host IDs across restarts and use the production Node liveness check.
The tests read the caller journal after the second process exits and
require a takeover with evidence that the earlier PID no longer exists.

On macOS arm64, run Vitest with V8 coverage for
`test/CrossHostRecovery.test.ts` in the engine store. The original two
SQLite cases took 65.12 seconds. With the new journal checks alone both
failed after 65.20 seconds with cross-host expiry evidence. Two runs
with the fixture change passed in 9.43 seconds each. These focused runs
do not satisfy the full package coverage gate. No deadlines changed.

The four in-process compensable snapshot cases spent about 40 seconds
waiting for retries in the full SQLite run. Use the Effect test clock
to advance the unchanged ten-second backoff after the restarted engine
schedules it. Check that the final dispatch has not happened a millisecond
before the deadline. The fifth case still kills a real child process.
