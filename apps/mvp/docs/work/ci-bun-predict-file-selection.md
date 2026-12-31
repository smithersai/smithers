---
title: Select Bun test files with predictive CI
status: done
area: ci
owner: Codex
updated: 2026-12-31
links:
  - ../../../../packages/ci/docs/predictive-ci.md
  - ../../../../packages/ci/src/predictive/BunSelection.ts
---

The optional Bun command scores individual test files, batches selected
paths within each package and can audit the skipped files independently.
The stored import index contains dependency syntax. Predicted skips never
create result cache entries.

All 82 targeted checks passed, including the regression where the selected
file passes and an omitted file fails. The three new modules have full
statement, branch, function and line coverage.
