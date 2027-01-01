---
title: Keep the factory execution graph out of read-only CLI startup
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/ci/src/api/LocalHost.ts
  - packages/ci/test/integration/FactoryEndToEnd.test.ts
---

Measure the modules loaded by a real status command and separate them
from work needed only by jobs. Preserve the shared observation cache,
the existing checkout snapshots and the original test deadlines.

A Node module hook counted 748 reachable local and dependency modules
when importing FactoryCli. Deferring observation and job execution until
the first job reduced this to 240 on the same checkout. The regression
test runs the actual status CLI, observes the local host loading and
checks that it loaded none of the three execution modules. It failed on
all three before the fix. A failed worker start settles its operation.
The same client can then retry and share its worker on the following sync.

All 20 host and end-to-end cases passed, as did the added recovery case
and 31 documentation tests. The checkout case finished in 74.8 seconds
on the Pro after two timeouts at the unchanged 120-second limit. The
machine load varied, so the module check is the repeatable comparison.
The filtered suites did not satisfy the package-wide coverage gates.
