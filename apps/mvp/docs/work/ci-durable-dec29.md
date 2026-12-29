---
title: Check cancellation receipts and ownership across a durable restart
status: done
owner: codex-dx
area: build
updated: 2026-12-29
links:
  - packages/smithers/test/RunsRetryCli.test.ts
  - packages/smithers/test/CliWave8A.fuzz.test.ts
  - packages/smithers/flows/time-travel/test/RealTimeTravelHarness.ts
---

A cancel can acknowledge a request before the host settles, or return
the final receipt. Check the exit code for that exact receipt. Follow
the run through cancellation and cancel again to require the terminal
response. A retry must still refuse all three starting positions and
leave every prior write untouched.

Require a fresh claim on both resumes in the adoption test. Wait for
the clock to advance before sending the next request. Keep the original
eight-second bound and include the last status if a transition stalls.

Use a short temporary path on Windows to leave room for jj operation
IDs. Keep stderr on initialization failures and remove the temporary
directory even when initialization fails before the fixture opens.
