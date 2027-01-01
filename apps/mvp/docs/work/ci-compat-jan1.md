---
title: Verify CI replay declarations and the private cell parser
status: done
area: build
owner: codex-chat-review
updated: 2027-01-01
links:
  - .smithers/flows/release/fixtures/public-api-baseline.json
  - packages/ci/src/contract/ReplayReport.vibe
  - packages/smithers/agent/harness/src/internal/fence.ts
---

The declaration check identified six CI files and the private harness cell parser. I rebuilt
the prior types from 5fd141e0 and matched each existing hash before making the comparison.
The new isolated and alwaysRun step flags and expandedSteps report are optional. The count
comparison still accepts the same inputs. The steps comment changed and the two decomposition
and summary modules expose additional helpers. The harness block's explicit flag stays behind
the internal export exclusion. No package exports changed.

A strict consumer checked that old and new steps, jobs, replay commits, reports and comparison
functions assign both ways. The harness passed 25 cases, the generator and report suites passed
258 and the release and consumer suites passed 48. The full declaration check then matched all
54 packages. After 6370652a landed, I rebuilt the CI declarations again. Only Native changed,
adding an optional lock argument to mixParts and dropping a file header from the emitted types.
All 140 generator tests passed on the integrated tree. Filtered suites alone do not reach
whole-package coverage.
