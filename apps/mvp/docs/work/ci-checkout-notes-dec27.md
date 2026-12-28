---
title: Match the generated checkout notes to the workflow
status: done
area: ci
owner: Codex CI comparison
updated: 2026-12-27
links:
  - ../../../../packages/ci/src/inventory/Actions.vibe
  - ../../../../packages/ci/test/generate/Round2.test.ts
---

The generated checkout disables credential persistence. Its notes now flag explicit requests to preserve credentials
and leave matching requests alone. The checkout itself is unchanged.

Four regression checks failed on the previous implementation. The updated inventory and generated workflow agree
for both boolean settings. The built CLI also passed apply and drift checks for both cases.
