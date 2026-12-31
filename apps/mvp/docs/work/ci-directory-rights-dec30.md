---
title: Check effective fixture permissions before exercising Windows failures
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/repo-targets/test-utils/windows-access.mjs
  - packages/smithers/flows/platform-node/test/AtomicFileSystemExecutable.test.ts
  - packages/smithers/flows/merge-queue/test/JjRepository.test.ts
  - packages/smithers/migrate/test/Detect.test.ts
---

The Windows runner listed two directories and created a file after the
permission setup returned success. Apply each denial to the current
Windows identity and verify it on the fixture before running the test.

Read back the explicit rule, verify the real operation is refused, then
remove just that rule and exercise the operation again. The same test
helper now reaches all three suites through their declared build inputs.
The four suites passed 115 cases locally. The ACL branch needs Windows.
