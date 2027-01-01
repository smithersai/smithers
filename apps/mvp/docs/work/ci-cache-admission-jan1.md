---
title: Exercise shared uploads and rate limiting through real HTTP requests
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/build/build-cli/test/RemoteCacheFastPath.test.ts
  - apps/mvp/docs/work/ci-remote-cache-joins-jan1.md
---

Under load, delaying each request by 20 ms let the cache finish without a
single HTTP 429. The admission case now starts cold, verifies slow-start
reaches eight with zero retries and holds the next eight requests together.
The server refuses four and completes four. Check all four retries, a single
capacity reduction to four, a complete cache hit and no warnings.

Both upload cases now use the same synchronization. Release the first PUT
after the second missing-blob probe has been consumed and drain both calls
even on a failed wait. The server still has to observe exactly two probes
and one PUT.

The cache and no-module-mocks files passed 89 cases together. Typechecking
and formatting passed. This selection exits nonzero at the package-wide
coverage gate. Only the complete build CLI run can establish that verdict.
