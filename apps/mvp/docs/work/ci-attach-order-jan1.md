---
title: Verify factory check order for both runner labels
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/ci/test/stage7/Coverage.test.ts
  - packages/ci/test/stage7/Latency.test.ts
  - https://github.com/smithersai/smithers/actions/runs/53192228711/job/164724738084
---

Reproduce the Linux attach order on the Pro. Preserve exact checks, remedies and ordering for both runner labels, and review the first progress benchmark.

The host's runner label contributes to the obligation identifier. Replaying
both labels reproduced the ordering failure only on the Ubuntu fixture.
Each invocation now checks both exact orders, with every required source,
reason and remedy in the revision and status. The evaluation at seed 6301
reported 13 passed, zero failed and zero missing. The test project typecheck
and formatting check passed.

The separate P41 timing failure predates the batch Git reads and isolated
tool probes. Keep its 30 fresh clients, two-second p95 and 90-second timeout.
This change makes no performance claim.
