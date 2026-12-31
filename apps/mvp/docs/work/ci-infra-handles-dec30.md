---
title: Close real file handles in the redaction fault tests
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/build/infra/scripts/redact-state.identity.test.ts
---

The Windows worker reported garbage collection of a live CacheWorker.json
handle while a later suite was running. Check real descriptors in the
owning case and preserve the injected close errors.

Three cases failed the new per-test handle assertion before the fix,
covering reads, temporary writes and directory syncs. Each close fault
now releases its own descriptor before returning the simulated error.
All 132 redaction and sandbox service cases passed locally. The four
files do not meet the whole infrastructure package's coverage thresholds.
