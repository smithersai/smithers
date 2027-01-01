---
title: Review generated CI observation declarations
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/ci/src/adapters/Workflows.ts
  - .smithers/flows/release/fixtures/public-api-baseline.json
---

Compare the compiled public declarations with the signed baseline and run the
release checks against the changed adapters.

The review covered the expanded CI adapter set, optional host tools,
commit and cache inputs, the optional build observation callback, the
database comment and import changes, and the checkpoint import. The
Windows directory restoration operation is additive. Existing package
export maps are unchanged.

The declaration gate rebuilt and matched all 54 public packages. All
33 release consumer tests and 76 selected adapter tests passed. A focused
adapter run alone cannot meet the package's full coverage requirement.
