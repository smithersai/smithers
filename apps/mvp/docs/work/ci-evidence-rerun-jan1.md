---
title: Run the printed evidence command in the host shell
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/agent/examples/41-check-evidence.ts
  - packages/smithers/agent/test/examples/41-check-evidence.test.ts
---

Check the actual output from the demo and paste it unchanged into the shell.
Compare the report and exit status after a real restart.

For the scratch filesystem example, require Windows access lists and POSIX
ownership checks before exposing the agent's two file tools.

Example 25 checks real Windows access grants on the tree before writing
notes.md. Only the host receives a process spawner for that check. Example 41
prints a PowerShell command on Windows and a POSIX shell command elsewhere.
Tests paste the command, compare the report and exit status, and round-trip
words containing whitespace, quotes and shell syntax.

All 26 tests passed together under Node on macOS, including the actual
restart and edit. The agent test typecheck passed. Focused coverage remains
below the whole package's 100% threshold. Native Windows checks are pending.
