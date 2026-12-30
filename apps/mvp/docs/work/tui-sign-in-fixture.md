---
title: Observe sign-in cancellation and record command exits
status: done
area: tui
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - apps/tui/test/setup.test.ts
  - apps/tui/src/setup.ts
  - apps/tui/test/record-command.test.ts
---

A parallel test run recorded only `started`. Delaying the shell fixture's
foreground sleep past the one-second shutdown window reproduced that failure.
The shell could defer its signal trap while it waited for another process.

The fixture now handles SIGTERM directly. It writes `started` after registering
the handler and `stopped` before exiting. The test waits for a complete start
record with a deadline. It still checks both records immediately after the
interrupted operation resolves. Production signal handling and timeouts are
unchanged. No provider or account is involved.

Two parallel runs also stalled inside the record command tests. The same six
cases completed alone. An exited child remained unreaped in the parallel
worker. The fixture now uses `execFile` so the event loop can process child
exit and stream events. It keeps the one-minute deadline, isolated environment,
exact output checks and noninteractive preload. Only a normal exit or the
expected missing-session status can reach the assertions.

From `apps/tui`, exercise record inspection with
`bun test ./test/record-command.test.ts --rerun-each=3`. Repeat cancellation with
`bun test ./test/setup.test.ts -t "stops the sign-in" --rerun-each=30`.
Run `bun test --parallel=3 ./test` for the surrounding suite.
