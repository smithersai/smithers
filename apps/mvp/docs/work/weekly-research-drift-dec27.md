---
title: Reconcile declarations for retry protection and CI runner coverage
area: ci
owner: codex-research
status: done
updated: 2026-12-27
links:
  - packages/ci/src/apply/Unscheduled.vibe
  - packages/smithers/agent/src/internal/RetryStep.ts
  - .smithers/flows/release/fixtures/public-api-baseline.json
---

Reviewed the emitted declarations against the previous sources. The new CI
helper describes missing variants. TargetMap has documentation changes only.
The internal retry selector adds a check before execution. Neither package
adds an export path or changes the previous selector signature.

The release checker matched all 321 CI declarations and 59 agent declarations
before the changes. It matched 322 and 59 with the three reviewed entries.
The existing selector compatibility cases and the executable CLI tests passed.
