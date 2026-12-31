---
title: Keep tracked memory paths under the selected workspace on Windows
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/agent/src/internal/memory/repo.ts
  - packages/smithers/agent/test/Memory.test.ts
---

Track down empty Windows selections for nested repository files. Preserve
the deny rules, scope to the selected directory, and keep arbitrary task
paths separate from jj's native display format.

Use NUL-terminated jj display paths, translate only native separators
from that listing, and refuse drive-qualified paths. All 83 memory
cases passed in a focused macOS run using a prebuilt native helper.
Package-wide coverage remains unsatisfied by this subset. A separate
real jj subdirectory probe kept private and untracked files out.

The release compiler reproduced the previous declaration digest. Its
only addition is jjPaths in the private repo module. The package still
blocks ./internal/* and its published exports are unchanged.
