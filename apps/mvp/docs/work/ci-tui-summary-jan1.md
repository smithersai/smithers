---
title: Check the recorded command in the terminal Summary replay
status: done
area: build
owner: codex-bun-process
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53192228711/job/164724737970
  - apps/tui/e2e/tui-runtime.test.ts
---

Six navigation and undo cases waited for a Summary row that omitted the
command. Match the recorded file count, command, exit, evidence and request
together before navigating. Keep the original waits and undo assertions.

The new check accepted all six captured screens and rejected 36 variants
with a changed count, command, exit, evidence or request. All six offline
terminal replays passed on macOS with Bun 1.4.1 and a private tmux server.
Formatting passed. The original CI run used Linux.
