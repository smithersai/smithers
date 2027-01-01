---
title: Keep Windows TAP failure names relative to the test directory
status: done
area: sdk
owner: codex-bun-process
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865912
  - packages/smithers/agent/std/src/internal/TestReport.ts
---

Compare duplicate test names across worktrees using the relative files in
Node's TAP report. Refuse attribution for paths outside the test directory.

The Windows fixture reproduced the absolute names before the fix. On macOS,
all 134 TestReport and TestRun cases passed with 100% coverage of TestReport
on all four metrics. One earlier run timed out before a separate output
fixture finished printing. The deadline and assertions are unchanged.
Type checking and formatting passed. The native Windows run is outstanding.
