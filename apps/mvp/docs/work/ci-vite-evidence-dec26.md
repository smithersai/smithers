---
title: Keep Vite dependency evidence from every environment
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - packages/smithers/build/build-cli/src/internal/ModuleEvidence.ts
  - packages/smithers/build/build-cli/test/ViteEnvironmentEvidence.test.ts
  - packages/smithers/build/build-cli/test/TestUnitsEvidence.test.ts
  - .smithers/flows/release/fixtures/public-api-baseline.json
---

Check that client and SSR module graphs sharing IDs cannot hide a dependency
from the incremental test planner. Preserve all coverage thresholds.

When Vite transforms the same file differently for the client and server,
an edit to a browser-only import could be treated as a shared change. Keep
each graph's ID and URL mappings together, then combine dependency facts.
A real Vite server now checks that either edit selects the importing test
through its dependency chain and leaves unrelated tests alone.

The adapter version changed to 2 so the new evidence has a distinct digest.
For the declaration review, reverting only that internal version and the
Linux job description in the emitted files reproduced all 54 prior package
baselines. The job option is still an optional boolean.
