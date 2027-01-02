---
title: Keep the prediction path fixture formatted
status: done
owner: Codex CI report review
area: build
updated: 2027-01-01
links:
  - packages/smithers/agent/harness/benchmarks/swebench/fixtures/check-make-preds.mjs
  - https://github.com/smithersai/smithers/actions/runs/53223798663/job/164820484358
---

Check the formatting of the prediction fixture without changing its
missing-file, empty-patch or artifact path assertions.

The pinned dprint 0.67.1 found one unformatted file. It changed the quotes
around a Bash printf argument and wrapped the expected path assertion. The
package now passes its formatting check. Both versions passed the prediction
fixture on macOS with Node 26.15.1. The parsed JavaScript trees match after
decoding string literals. Four deliberate changes to the fixture were
distinguishable in that comparison. Windows execution remains separate.
