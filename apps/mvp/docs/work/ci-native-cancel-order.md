---
title: Trace the native cancellation race on Linux
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/test/NativeCancelledModuleCleanup.test.ts
  - packages/smithers/src/internal/NativeControl.ts
---

Reproduce the stalled second request without changing the cancellation
deadline, ownership checks, catalog isolation or terminal assertions.

A cancellation with a committed request held the control writer while
reading engine state. At the same time activation held the engine
writer while reading ownership on that control connection. Forcing
this order reproduced the two-minute timeout. Activation now reads
ownership and explicit release grants through an independent,
read-only connection to the control database the engine selected.

The forced overlap finished in 2.73 seconds after the change. The new
regression timed out before it and now sees only committed ownership,
including the new owner immediately after commit. The focused run
passed 170 cases across ten files, with three PostgreSQL cases skipped
because no test database was configured. It missed full CLI coverage.
The focused typecheck passed and all 248 emitted CLI declarations
matched their pre-change output. Hosted platform gates remain pending.
