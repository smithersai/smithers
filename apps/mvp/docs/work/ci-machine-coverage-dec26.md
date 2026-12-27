---
title: Verify mounted machine setup and wait for real server readiness
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - packages/smithers/build/build-cli/test/Machine.test.ts
  - packages/smithers/build/build-cli/test/MachineExecution.test.ts
---

The server tests now wait for the listening callback. A failed bind closes
the pipe without a ready byte. All three large-server rounds still check
that the port is free immediately on return. The CPU tests still require
two seconds of user work and sample usage between batches of that work.

Four new cases check mounted views with and without Git, staging when a
lease falls back to cloning, and preservation of unrelated worktree
settings. The home test also checks a template without links.

In one Linux arm64 comparison with strace and the native reaper, the
execution suite took 116.48 seconds before and 95.74 seconds after. Across
the three machine suites 155 tests passed. Both remaining cases passed
separately without the reaper. On macOS 106 passed and 51 were skipped.

The Linux run with the reaper covered every statement, function and line
of Machine.ts. Branch coverage rose from 97.16% to 99.29%, still below
the 100% threshold. The Windows path and both Git directory fallbacks
remain uncovered in this run. This measurement covers these suites only.
