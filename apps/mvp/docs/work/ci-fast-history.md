---
title: Exercise fast checks with a truncated failure history
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../packages/ci/test/live/CheckCache.test.ts
---

A truncated local history must leave all required checks selected. Verify that
the runner gets no priority hint, a failing verdict reaches the caller and
the original file remains available for diagnosis.

All 144 live check and report cases passed on Linux. The measured source
`src/live/Check.vibe` reached 100% on all four metrics. The package lint and
format targets also passed.
