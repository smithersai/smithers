---
title: Include the MVP infrastructure workflow in release lint
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/ci/test/workflows.test.ts
---

The new workflow must be listed in the root declaration, its generated
CI arguments and the release arguments. The tracked hygiene check caught
all three omissions. Include the workflow in the target inputs and in
the test that checks both invocations.

Run `node packages/repo-targets/contracts/check-tracked-hygiene.mjs`
from the root and run actionlint on the complete workflow directory.
Verify the generated target index and CI file match the declaration.
