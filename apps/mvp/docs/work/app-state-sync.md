---
title: Clarify plan updates and validate app-state JSON inputs
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/app-state/src/PlanTree.ts]
---

The plan model applies sibling order at creation and on explicit moves.
A content update preserves order. A regression test now covers all three
transitions against the behavior in the Lean definitions.

JSON serialization rejects sparse arrays and non-record objects such as
maps and dates. The Pins subpath now exposes the same reducer as the root.

Thirteen focused Vitest cases passed. Node resolved the subpath, and the
production and test TypeScript checks passed. The Lean oracle and full
differential suite were outside this focused run.
