---
title: Exercise container shells with native host fixtures
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/agent/std/test/TreeFingerprint.test.ts
  - packages/smithers/flows/sandbox/test/SandboxCloudProviders.fuzz.test.ts
---

Reproduce Windows launcher selection and preserve process, output and file
checks in the shell and Kubernetes suites.

The shell fixture resolves the MSYS executable and signals the process in
the shell's PID space. It checks which launchers actually exist, verifies
the child is alive before stopping it and tests literal argument transport.
The Kubernetes fixture maps guest paths to the test working directory and
checks the bytes and the supervisor's PID file.

Seed 20261133 exposed an outdated success expectation for an unchanged
edit. The fixture now requires an invalid_input refusal and byte equality,
then a successful edit with exactly one replacement and the expected bytes.

The full standard library suite passed 2,082 tests with four platform skips
and 100% on all four coverage measures on macOS. The provider fuzz file
passed three cases including Kubernetes with its existing Linux-only case
skipped. Four other sandbox tests failed under load. Rerunning all three
affected files passed 65 tests with the same deadlines. Native Windows and
Linux results are still required.
