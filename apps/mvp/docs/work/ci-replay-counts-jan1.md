---
title: Verify the replay target-count accessor from the public package
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/commit/82d2aa6bdeb8e913acfbd7f07990edd0a0d645ef
  - packages/ci/test/docs.test.ts
---

Review the declaration change. Pin a consumer that compares counts per
revision, including two mismatches that cancel across the whole report.

The release build changed only `contract/ReplayReport.d.ts`. It adds
`differentTargetCounts(ReplayCommit): boolean` to the existing public
namespace. No earlier type or signature changed. The consumer checks
a cache hit, then compares commits with seven and nine executed targets
against two baselines of eight. The total still matches, but a speedup
claim would mislead the reader.

All 147 report and documentation tests passed. The focused Vitest
command retained the package-wide thresholds and reported its coverage
shortfall. The reviewed declarations match all 54 package baselines.
