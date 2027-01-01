---
title: Identify both jobs when platform action keys disagree
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/repo-targets/contracts/ci-inventory.test.mjs
---

The Windows inventory failure reported two opaque action keys. Show both
jobs and platforms and identify which recorded action fields differ.
Keep command arguments and input values out of the message. A mismatch
must fail even when every recorded field matches.

All six selected inventory tests passed. They include the CLI coverage
and failure gates, host eligibility, command discovery, artifact isolation,
and the new diagnostic cases. The Windows action mismatch still needs
a hosted run to identify its cause.
