---
title: Protect completed actions when a parallel run is interrupted
status: done
area: agent
owner: retry
updated: 2026-12-27
links:
  - packages/smithers/agent/src/internal/RetryStep.ts
  - packages/smithers/agent/test/RetryStep.test.ts
  - packages/smithers/test/RunsRetryCli.test.ts
---

[Issue #5474](https://github.com/smithersai/smithers/issues/5474) showed that
a cancelled parallel run can leave one action without a recorded outcome.
The CLI could still start a retry from a completed sibling, even though the
interrupted action might already have written to an external system.

Preserve the retry selector’s diagnostics, then check action outcomes before
executing the chosen retry. If a scheduled action has no settlement, name it
and ask the operator to reconcile external effects. Keep intentional reruns
available for fully settled runs.

In the SQLite regression, the original CLI wrote each of three entries
twice after cancellation and retry from `First`. The guard refused that
retry and left each entry written once. All six CLI cases and eleven agent
tests passed in Cloudflare with 100% coverage of `RetryStep.ts`. All four
archived selector cases passed unchanged. The source tests used the rc.29
filesystem helper. Verify the next published CLI separately.
