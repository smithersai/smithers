---
title: Verify the CLI cache declarations before release
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - .smithers/flows/release/fixtures/public-api-baseline.json
  - packages/smithers/build/build-cli/src/internal/CobuildLocalStore.ts
  - packages/smithers/build/build-cli/src/internal/ObservedReads.ts
---

Comparing declaration builds before and after the lock and observation fixes
showed two changes. The local store can receive an optional file opener.
The observation callback has a more precise comment with the same signature.
Both modules remain internal. No export path changed.

Existing callers type-checked against the new declarations. Invalid openers
and missing options were rejected. The declaration check matched all 54 packages.
