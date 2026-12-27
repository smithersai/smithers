---
title: Keep settled engine runs out of the resume queue
status: done
area: sdk
owner: codex-control-settlement
updated: 2026-12-27
links: [../../../../packages/smithers/control/src/SqlControlRuntime.ts, ../../../../packages/smithers/control/test/SqlControlRuntimeEdges.test.ts]
---

The engine can finish a run without rewriting its control summary. Use the terminal status from the run store before filtering a page, returning a summary or accepting a resume. Preserve the distinction between a parked run and one waiting for approval while the run is open.

Regression cases cover completion, failure and cancellation after an earlier resume request. They check that no new sequence is allocated, no stale ownership is exposed and the query results agree with an individual lookup.
