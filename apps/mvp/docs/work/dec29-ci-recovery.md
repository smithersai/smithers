---
title: Keep the December 29 CI checks consistent with the runtime
status: in-progress
area: build
owner: codex-recovery
updated: 2026-12-29
links:
  - .smithers/flows/test/coding-gates.test.ts
  - packages/ci/PACKAGE.ts
  - .smithers/flows/release/fixtures/installed-consumer/release-recovery.mjs
---

Follow the failures on c1cdda6a15. Verify replay with input recording enabled,
keep unproven coding checks uncached and exercise cancellation on the CLI.
