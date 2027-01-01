---
title: Verify overlap in the exported Map without racing a timer
status: done
area: patterns-site
owner: codex-automated-testing
updated: 2027-01-01
links:
  - apps/patterns-site/controls-export.test.mjs
  - https://github.com/smithersai/smithers/actions/runs/53079578712/job/164368078037
---

Delaying the second action by 150 ms reproduced the Linux peak of one. The first two actions now wait for each other, with a ten-second failure deadline. The second finishes first while results retain input order. A separate worker count catches excess concurrency even if a third worker starts late.

All eight export tests and nineteen runtime control tests passed locally. Delaying either action passed. A single worker, three workers, reversed results and acceptance of a fifth item each failed as expected.
