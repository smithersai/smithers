---
title: Test cooperative build storage and lease handling
status: done
area: ci
owner: codex-release
updated: 2026-12-26
links:
  - packages/smithers/build/build-cli/test/CobuildLocalStore.test.ts
  - packages/smithers/build/build-cli/test/CobuildRemoteStore.test.ts
  - packages/smithers/build/build-cli/test/CobuildSession.test.ts
  - https://github.com/smithersai/smithers/actions/runs/52031399555/job/160880589986
---

The hosted Build CLI passed 6,995 tests but missed its coverage gate.
Added tests for local record and mutex recovery, remote response bounds
and failure handling, and session cancellation and publication decisions.
The tests use temporary stores and the injected HTTP transport.

On macOS, run the five Cobuild suites together with V8 coverage for
`src/internal/Cobuild*.ts` from the Build CLI package. All 209 tests passed,
including the original 75. The six modules reached 99.04% line coverage
and 98.10% branch coverage. The remote store reached 100% across all
four metrics with these suites together. The overall gate still fails.
Local filesystem error handling and session branches remain open.
No existing tests or thresholds changed.
