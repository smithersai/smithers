---
title: Use a host file for the Windows Bun process owner
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/flows/platform-node/src/internal/ProcessSupervisor.ts
  - packages/smithers/flows/platform-node/test/ProcessSupervisorFailure.test.ts
---

Verify the configuration exists at spawn. Preserve isolation from user Bun
configuration, the job attachment and both activation handshakes.

The first test reproduced the missing configuration. Bun now receives a real
empty file created exclusively in the owner's private directory. A second
test checks that a preexisting configuration stops startup before spawn.

The complete platform-node suite passed on macOS with 1,812 tests, 32 skips
and 100% statements, functions, branches and lines. Typechecking and source
lint passed. The independent [Bun TLS issue](windows-bun-platform-jan1.md)
still needs a native Windows run. Authentication and job checks are unchanged.
