---
title: Match Windows command paths against the declared slash globs
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/agent/std/src/internal/EnvelopePrecheck.ts
  - packages/smithers/agent/std/test/EnvelopePrecheck.test.ts
  - packages/smithers/agent/std/test/Bash.test.ts
---

A registered terminal refused a read of src/a.ts within src/** on
Windows. Check both read and write patterns under the real Windows
path implementation and keep diagnostics in native spelling.

The regression failed with the Win32 path service on macOS before
the change. Compare native roots before translating Windows separators
to the slash-delimited glob syntax. The 236 precheck, path and Bash
tests passed, including sibling names, distinct drives, write refusals
and POSIX filenames. The native Windows result is pending.
