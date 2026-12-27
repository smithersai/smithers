---
title: Omit incomplete fast-mode totals from replay reports
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - packages/ci/src/report/Timing.ts
  - packages/ci/test/report/Round2.test.ts
---

Stopped and flaky replay reports could display a saved fast-mode total even
when a passing commit had no fast run. The text and HTML reports now omit
that total and keep the available per-commit times. A failed baseline still
does not count toward coverage.

The focused report suite passed all 18 tests. The regression covers both
renderers with incomplete and complete fast-mode measurements.
