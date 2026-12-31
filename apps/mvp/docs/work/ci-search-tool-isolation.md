---
title: Isolate remote search tool paths per child process
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/agent/std/test/RemoteSearch.test.ts
---

Exercise both missing-tool diagnostics without depending on a Windows
host symlink to /bin/sh or mutating the test worker's PATH.

Running the two searches concurrently reproduced the process-wide
PATH change. All 14 cases passed locally after restricting the tool
path to each child. The focused typecheck passed. The filtered test
run did not meet the package-wide coverage thresholds. The Windows
runner still needs to confirm the native shell path.
