---
title: Explain when to keep CI unchanged
status: in-progress
area: build
owner: Codex
updated: 2026-12-28
links:
  - packages/ci/src/report/Timing.ts
  - packages/ci/examples/review-revisions.md
---

Base the replay recommendation on matched, passing runs and elapsed time.
Keep every required check. Separately try an opt-in review of what changed
between two commits without transferring approvals or cache eligibility.
