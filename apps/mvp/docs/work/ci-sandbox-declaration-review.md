---
title: Review the sandbox workdir declaration after the documentation edit
status: done
owner: Codex
area: build
updated: 2027-01-01
links:
  - apps/mvp/docs/work/ci-sandbox-workdir-docs.md
  - packages/smithers/flows/sandbox/src/internal/rootedPath.ts
  - .smithers/flows/release/fixtures/public-api-baseline.json
---

The drift check includes documentation in emitted declarations. Commit
`52209b659c28` changed the description and JSDoc tags of `isWindowsWorkdir`.
The old source still emits the recorded digest. The new declaration differs
only in that comment. The signatures of `isWindowsWorkdir` and `rootedAt`
and the package exports are unchanged. Both export maps block the internal
path. This requires no consumer migration or release note.

Compiled the two source revisions with TypeScript 5.9.3 and VibeLang 0.0.13.
Each compiler emitted the same declarations for each revision. A strict
consumer fixture checked assignability in both directions and rejected
invalid calls. All eight rooted path tests passed. The focused baseline
comparison failed before the one-entry refresh and passed afterward.
The repository-wide declaration build runs in CI.
