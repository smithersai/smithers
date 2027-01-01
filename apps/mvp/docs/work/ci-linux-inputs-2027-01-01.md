---
title: Check database lifetimes and cancellation in Linux CI
status: done
area: ci
owner: codex-ci
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53030241485
  - packages/smithers/build/build-cli/test/CobuildProtocolAndStore.test.ts
  - packages/smithers/flows/test/examples/37-host-containment.test.ts
  - packages/smithers/test/NodeComposition.test.ts
---

Abort the contended renewal when the backoff listener is installed. With
a 35 ms delay opening the lock, the previous timer missed both abort
lines. The revised test executed both. The two Cobuild suites passed
114 tests three times with full V8 coverage of CobuildLocalStore.

Check that failed publication reports the link collision and leaves the
destination directory empty. Require one shared control writer and one
activation reader. On POSIX, check that both descriptors close. Isolated
SQLite tests passed and rejected a duplicate writer and a missing reader.
Hosted CI still needs to exercise the complete host and CLI compositions.

The agent inputs and sandbox JSDoc landed separately in ecf9c23a and 52209b65.
