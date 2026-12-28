---
title: Check the build CLI declarations for exported checkouts
status: done
area: ci
owner: taber-codex
updated: 2026-12-27
links:
  - packages/smithers/build/build-cli/src/internal/ObservedReads.ts
  - packages/smithers/build/build-cli/src/internal/RuleContract.ts
  - packages/smithers/build/build-cli/src/internal/KeptCheckout.ts
---

The release check includes internal declarations. The path-sensitive
cache fix added optional machine digests to observed records and an
optional host digest to the rule contract. Existing records can omit
these fields. The checkout copy helper now has its own internal module.

Compare declarations with and without the path-sensitive change while
holding the copy helper fixed. Only ObservedReads and RuleContract
change. Record both alongside the helper's declaration. The package
keeps internal subpaths closed and its public exports unchanged.
