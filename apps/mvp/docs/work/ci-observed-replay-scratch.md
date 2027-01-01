---
title: Isolate npm replay tools from sibling suites
status: done
area: build
owner: codex-core-systems
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53030241485/job/164207859183
  - packages/ci/test/cli/observed.test.ts
  - packages/ci/test/cli/replayPath.test.ts
---

All five repair misses named the outer build's .flows/tmp. Node checks that
parent while resolving npm through the suite's tool link. Starting another
suite can add a directory there. The log does not identify the writer.

Share the script-chain fixture's private tool copies with the npm replay.
Preserve declared links, refusal scripts, PATH order and all hit floors.
The recorder still invalidates a real directory listing on rename.

The isolated Vitest regression passed twice. Local npm lookup probes on
both source revisions reproduced the parent dependency only on the shared
path. The complete five-commit replay requires Linux CI.
