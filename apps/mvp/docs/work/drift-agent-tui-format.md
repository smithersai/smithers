---
title: Restore the Smithers formatting, documentation and target index checks
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/blob/74a4dd4aedc8e8bbd543f5e45e96ccb0aef3052a/.github/workflows/drift.yml
---

The per-commit check found formatting drift in the coding agent and TUI,
a stale plugin page and a stale target index. Refreshing the plugin page
also changed the combined reference that agents read.

Both package format checks and all seven site generation checks passed.
Regenerating the target index added four guides to the package docs and
16 source files to the JSDoc tree and both code review targets. Comparing
the decoded review policies confirmed that every prior path remains in
scope. The known-failure list is still empty.

On Node 26.15.1 the workflow, script wiring, toolchain and hygiene
contract suites passed 119 tests. The opt-in acceptance case for a
completed GitHub check was skipped. The index matches all 2,941 eligible
package sources and the 2,559 TypeScript files among them.
