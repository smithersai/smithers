---
title: Run the sandbox and fail-only report fixtures on Windows
status: done
owner: codex-chat-review
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865912
---

The Windows job could not spawn the guest's /bin/sh on the host.
The AWS and Microsandbox fixtures now use Git for Windows to run the
guest scripts. AWS keeps host paths out of shell source. Microsandbox
reports a process ID only after the child starts.

The report example classified a child killed through its handle with
SIGKILL as a timeout. The runner now checks for the timeout signal,
SIGTERM. The regression retains all 3,000 bytes of stderr and the
signal diagnostic. The real timeout still reports exit code 124.

On macOS, all 12 report tests passed under Node. Both sandbox fuzz
tests passed under Node and Bun, including a Bun run with spaces and
quotes in the temporary path. Native Windows verification remains open.
