---
title: Stop a retained issue worker once per generation
status: done
area: flows
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../.smithers/flows/issue-sweep/work/flow.ts
  - ../../../../.smithers/flows/issue-sweep/test/remote-job-restart.test.ts
---

A live rollback can race the durable stop for a parked job. Serialize
stops for the same generation within a host. After a successful cleanup
the assignment is gone, so replay can acknowledge it without another stop.
A failure leaves the assignment available for retry. Different generations
can still stop concurrently.

Test two competing stops and replay on a fresh adapter. Also check a
mismatched key, a failed save and an interrupted caller using the real
engine. The process fixture loads VibeLang just as the parent does.
