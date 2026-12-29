---
title: Count native file lookups behind POSIX trace names
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/smithers/build/build-cli/test/ObservedReads.test.ts
  - packages/smithers/build/build-cli/src/internal/ObservedReads.ts
---

A strace record treats a path beginning with a drive letter as a relative
path. A test that copied the Windows path of the outside file into the
record therefore looked for it under the workspace.

Keep the trace rooted at `/ws` on every host. Resolve its names against
the real temporary directory when reading the files. Count calls at
that boundary, where different spellings of the same path would count
as duplicate lookups. Require one lookup for each of the two files,
the absent path and the outside file. Keep the exact recorded names
and the check for any other duplicate lookup.
