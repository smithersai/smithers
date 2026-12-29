---
title: Require input evidence for factory tests
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - .github/scripts/ci/cloud.test.ts
  - .smithers/flows/PACKAGE.ts
  - packages/repo-targets/contracts/ci-inventory.test.mjs
  - packages/repo-targets/test/BuildLibrary.test.ts
---

The CI inventory rejects explicit cache reuse on general NodeTest and
Vitest runners. Three factory declarations bypassed this policy. Keep
their sources and dependencies for selection and require proof before
a previous run can supply a verdict.

Windows also found a false alarm in the declaration checker test. Check
the entire native filename and the exact module specifier, including
its forward slashes. Both invalid imports must still be refused.

The local CI bootstrap runs under Bash. Read the checkout path from a
separate Bash process in the known repository directory and require the
same two leading PATH entries, in order, including both full paths.
