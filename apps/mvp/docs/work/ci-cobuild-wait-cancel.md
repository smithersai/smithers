---
title: Exercise cancellation while a cobuild renewal sleeps
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/smithers/build/build-cli/test/CobuildLocalStore.test.ts
---

Shard 3 missed the abort handler inside the local mutex delay. Hold the
lock with another writer, cancel after registration and verify that the
delay, lease and lock each have the expected lifetime.

All 58 local-store tests passed. The new case adds the two previously
missing lines and covers the last function in CobuildLocalStore. Scoped
typechecking and dprint passed. Vitest still enforces the package-wide
100 percent gate and exits nonzero when run on this single suite.
