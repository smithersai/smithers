---
title: Explain when to keep CI unchanged
status: done
area: build
owner: Codex
updated: 2026-12-28
links:
  - packages/ci/src/report/Timing.ts
  - packages/ci/examples/review-revisions.md
---

The terminal, HTML and JSON reports distinguish insufficient evidence,
no change and a side-by-side trial. A trial needs three distinct commits
and elapsed savings of at least 5s and 10% on average and on most commits.
This heuristic keeps a short check or a single outlier from driving a rollout.
The review experiment stays in the source tree. Neither feature changes CI
requirements, approves a revision or authorizes reuse.
