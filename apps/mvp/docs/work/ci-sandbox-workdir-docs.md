---
title: Document how the sandbox recognizes Windows workdirs
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/smithers/flows/sandbox/src/internal/rootedPath.ts
---

The repository JSDoc check and the sandbox linter reported three errors
on the same internal predicate. Describe the guest path convention and
use the package tags for a private helper.

Reproduced all three errors with the root ESLint configuration. Both
configurations and dprint now pass on rootedPath.ts. All eight path
tests passed with all 19 branches covered. The focused command exited
nonzero on the full sandbox coverage requirements.
