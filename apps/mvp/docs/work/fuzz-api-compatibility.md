---
title: Check the fuzz declaration baseline against published imports
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/fuzz/CHANGELOG.md]
---

The release checker includes documentation in its declaration baseline. The clock and replay fix changed the descriptions of codec fallback, feature counts and simulation budgets. Only the two corresponding declaration entries changed.

Compared all eight emitted declarations with the parent of 744915e7. The exports and TypeScript tokens match. The canonical package's two fuzz test files and a consumer of the changed interfaces type-check against both declaration sets. The existing Unreleased notes cover all three changes.
