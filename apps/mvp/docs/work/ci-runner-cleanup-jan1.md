---
title: Check cold execution costs and preserve results on cleanup failure
status: done
area: build
owner: codex-chat-review
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439544/job/164666865715
---

A cold build reports its duration through the cache publication. The private
read counter no longer forwards an unused second way to report a cost. The
real cache emits one execution observation and one put for the target, then
only a local hit on the next run.

The cleanup case moves the fixture's scratch directory after a real command
exits and replaces it with a file. The command succeeds and the file survives.
V8 counted one execution of the removal error handler on macOS.

All 24 BuildEvidence cases passed with one worker on Node 26.15.1. The
package test typecheck, runner lint and formatting checks passed.
