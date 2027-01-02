---
title: Explain when to keep CI unchanged
status: done
area: build
owner: Codex CI report review
updated: 2027-01-01
links:
  - packages/ci/src/report/Timing.ts
  - packages/ci/examples/review-revisions.md
---

The terminal, HTML and JSON reports distinguish insufficient evidence,
no change and a side-by-side trial. A trial needs three distinct commits
and elapsed savings of at least 5s and 10% on average and on most commits.
This heuristic keeps a short check or a single outlier from driving a rollout.
The review experiment stays in the source tree. Neither feature changes CI
requirements, approves a revision or authorizes reuse.

A saving just below five seconds can round up to the trial minimum.
Both report views now say when elapsed savings are below that minimum.
The reason names the missed average or explains that too few commits
qualified. Sub-millisecond changes retain their direction.

The regression in `packages/ci/test/report/Round2.test.ts` uses five
commits. Four saved five seconds each and one saved 4,848 milliseconds.
The average was 4,969.6 milliseconds. The recommendation stays unchanged.

For whole milliseconds with safe integer totals, compare total savings
with five seconds per commit and one tenth of the baseline total. Subtract
before dividing so an exact win survives averaging. The tests cover both
thresholds, one millisecond short, and changes in commit order. Fractional
measurements and totals outside the safe integer range still use the
overflow-resistant means.
