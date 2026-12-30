---
title: Wait for debug probes before reading the TUI log
status: done
area: tui
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - apps/tui/test/debug.test.ts
  - apps/tui/src/debug.ts
---

A slow start on the third child exhausted the five-second test deadline.
The quiet probe never checked the exit status. Reading the log could then
report a missing file, or even pass after a failed child wrote its summary.

Each probe now uses asynchronous execFile with a ten-second child deadline.
A failed exit rejects before the test examines the log. The test budget
allows each child its own deadline and time for cleanup. The fixture clears
inherited stderr preferences before setting up each case. Production debug
logging and exit behavior stay unchanged.

With a 1.8-second delay per child, the old test reported a timeout and a
missing file. The new fixture completed and still rejected both early and
late failures. A stuck child hit the per-process deadline. Twelve repeats
passed, as did the parallel debug, setup and recorder checks.
