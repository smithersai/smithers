---
title: Exercise native hosts and POSIX sandbox guests independently
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/flows/sandbox/test/StdinRedirect.test.ts
  - packages/smithers/flows/sandbox/test/VercelSandbox.test.ts
  - packages/smithers/build/build-cli/test/ObservedReads.test.ts
---

Keep real commands and real file reads in both guest fixtures. Verify
that trace fixtures distinguish the enclosing checkout from their own
index, including when the temporary drive differs from the workspace.

Resolve the guest working directory with the shell, keep uploads and
cleanup on that filesystem, and check the resulting bytes. Model Linux
directory link counts from live children when the host supplies no
usable count. The local run passed 45 sandbox and 215 observed-read
cases. Nine existing platform or native-binary cases did not run here.
Windows verification still requires a Windows runner.
