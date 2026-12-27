---
title: Journal writes and device migration outcomes
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [effect-tanstack-db-and-effect-electric.md, ../../../../packages/effect-tanstack-db/README.md]
---

Verified the `@smthrs/effect-tanstack-db` catalog entry against TanStack DB
and SQLite. A first write starts sync even before preload. Closing an idle
journal now releases cursor waiters, and a source ending before its first
snapshot fails preload. Persisted sync with a lock requires a stable, nonblank
collection id before the election starts.

Archive failures identify `device_kept` and retain the SQL cause. Rolled-back
transactions leave the archived and discarded row counts unchanged. Nine
regressions failed on the previous implementation. All 481 tests passed twice
with full coverage.
