---
title: Exercise cache directory replacement without timestamp polling
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/blob/acb3ade0044f15e986e1005079e9e2b43280ea89/packages/smithers/build/build-cli/test/CacheAdminRaces.test.ts
---

On a filesystem that leaves access times unchanged, the cache listing
could finish before the test swapped a shard. All 600 entries were
returned. Observe the real directory entry as the listing examines it,
replace that shard with a symlink, and preserve the original answer.
The listing must return exactly 300 entries from the untouched shard.

The original failed on Linux. With the change, all 16 tests passed.
Removing the subsequent path check in a disposable copy restored the
600-entry failure. Restoring that check passed all 16 tests again.
