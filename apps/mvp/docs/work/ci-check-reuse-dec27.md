---
title: Separate matching results from verified CI reuse
status: done
area: build
owner: Codex
updated: 2026-12-27
links:
  - packages/ci/src/live/Evidence.ts
---

Keep offline parity comparisons available. Require paired check receipts for a reuse claim and a distinct control hit through a failing edit and its repair for a changed-input claim. Exercise missing, stale and conflicting evidence.
