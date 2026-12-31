---
title: Stage Windows checkpoints under the configured cache
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/agent/std/src/internal/GitWorktree.ts
  - packages/smithers/agent/std/test/Checkpoints.test.ts
  - packages/smithers/agent/std/test/CheckpointsFixture.test.ts
---

The cache fallback ignored drive-qualified paths and the parent lookup
split only on slashes. Compare canonical paths in the real Git fixture.
Check the exact staging arguments and keep relative paths ineligible.

Three native path cases failed before the change. All 114 checkpoint,
relocation and deadline cases passed locally after it. The real Git
fixture now proves it cannot create a sibling before staging under
the cache and compares canonical paths, including short Windows names.
The 49 build graph cases passed and no existing dependency disappeared.
The focused run falls short of package coverage. Windows execution is
still required to verify the host permission setup.
