---
title: Preserve recorded engine ancestry and clear stale execution times
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/gateway/docs/api.md]
---

The execution tree now prefers recorded run decisions over attempt and
state lineage. A partial trace can still use lineage until a decision
arrives. Reopening a span clears the previous end time.

Approval verdicts use the first line of the question. A positive cost
that rounds to zero appears as `<$0.0001` on the card. The public
`usd` formatter retains its fixed precision.

Sixteen regressions failed before the changes. The final offline run
passed 401 tests across twelve suites. Both changed source files reached
100% line, statement, function and branch coverage in that run.
