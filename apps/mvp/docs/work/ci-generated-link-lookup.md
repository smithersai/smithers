---
title: Cover generated link read errors independently of filesystem name limits
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/build/targets/src/GeneratedFile.ts
  - packages/smithers/build/targets/test/GeneratedSymlink.test.ts
---

macOS ran 3,963 assertions and stopped at 99.99 percent coverage.
Exercise a short, valid link whose target lookup fails after lstat,
including both a disappearing leaf and a real I/O error classification.

All 380 cases passed across the 11 selected test files. The summary
for GeneratedFile reports 200 of 200 lines, 139 of 139 branches,
33 of 33 functions and 221 of 221 statements. The trace records
line 517 executing after the injected I/O error. The link on disk
survives both cases and passes a second check. The focused typecheck
passed. This subset does not meet the full targets coverage gates.
