---
title: Send one stop when a queued flow gets a seat
status: done
area: tui
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - apps/tui/src/flows.ts
  - apps/tui/test/flow-control.test.ts
---

The admission notification can deliver another stop while a restored run
still says requested. The subscriber and prepare both sent a cancellation
for that run. Leave the stop on the saved request and let prepare send it
after attaching the watch.

The local control host received two calls before the fix and one after it.
All three full-pool paths and all 92 flow tests passed, including retry
after a refused stop. The [hosted Linux run](https://github.com/smithersai/smithers/actions/runs/52680289708/job/163056419669)
later timed out after 120 seconds in the admission case.

On December 30, the original Linux suite passed 3,091 cases with one
skip at `78d2795`. All three cases also passed six times with timing
probes. A cleanup-only trial then timed out in the direct stop case
after two run leases lapsed. The cause of the timeouts is still open.

The fixture now waits for all three Hold actions to appear as running
before retrying the saved stop. It keeps all three requests concurrent,
waits for both stop calls and checks the cancelled IDs in the store.
The engine can finish a cancellation after the control service accepts
it, so the test allows the list to catch up. Cleanup stops only the
remaining held runs. The 120-second test limit is unchanged.
