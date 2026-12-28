# Review Seeded-Bug Scorecard

Two numbers live here, and they measure different things.

## The gate: the offline pipeline score

`baseline.json` records this run per fixture, and `bun
.smithers/flows/review/seeded-bugs/run.ts` fails when a fixture disagrees with it. The
reviewing seat is `deterministicReviewer.ts`, so the score is reproducible and
free, and what it grades is the pipeline: diff ingestion, per-file fan-out,
scoping, anchoring, de-duplication, and the scorer's matching.

Each record holds the fixture's status, its matched and missed counts, one
anchor per planted bug naming the line the review anchored to and the severity it
assigned, and every false positive's path, line, severity and category. Counts
alone cannot see a finding that slides inside the three-line match tolerance or
one that keeps its line and drops from critical to info, so these are part of the
gate.

Recorded 2026-12-28. The offline reviewer now recognizes a removed fallback that
gained a `!`, which finds `deleted-null-check-config`; five fixtures were added.

| Metric | Value |
| --- | ---: |
| Fixtures | 21 |
| Planted bugs | 16 |
| Clean controls | 5 |
| Recall | 68.8% (11/16) |
| Precision | 91.7% (11/12) |
| F1 | 78.6% |
| Content-blind floor (F1) | 48.6% |
| Right line, wrong category | 0 |
| Mean absolute anchor offset | 0 lines |
| Tight-anchor rate | 100% |
| Severity exact-match rate | 100% |
| Mean severity ordinal error | 0 |
| False positives on clean controls | 0 |

The offline reviewer has signals for five of the seven bug classes
(`missing-await`, `off-by-one-boundary`, `sql-injection`, `deleted-null-check`,
`tautological-test`) and none for the other two, and inside the classes it does
cover it only fires on the shapes its signals match. Five of the sixteen planted
bugs go unfound.

### Missed fixtures

`baseline.json` records a missed planted bug for each of these, and
`score.test.ts` fails when this list and the baseline disagree.

- `cross-file-signature-mismatch`
- `deleted-null-check`
- `off-by-one-boundary`
- `resource-leak`
- `resource-leak-timer`

That is the point: recall measures the reviewer, and the reviewer is
deliberately weak. Anchor accuracy, severity calibration, and the clean-control
count measure the pipeline, and those are the numbers a code change moves. The
one false positive is also the reviewer's: two of its signals fire on the same
line of `missing-await-flush`.

## The reference: a live model's score

`bun .smithers/flows/review/seeded-bugs/run.ts --live` runs the same suite against real
seats and writes a timestamped report under `.report/`. It spends real inference
budget and is not a gate, because a model's score is not reproducible.

No live score is recorded. The previous one predates the current review flow, the
category rule and five of the fixtures. Record a new one only from a run that
exits `0`, with its date, model and content-blind floor.

## Metrics

- **Match:** a finding in the planted bug's file, under its category, covering a
  line within three of it. A range of more than seven lines matches nothing.
- **Recall:** matched planted bugs divided by all planted bugs.
- **Precision:** matched findings divided by matched findings plus false
  positives. Findings on clean controls count as false positives. With no
  findings it is `n/a`.
- **Content-blind floor:** the best F1 a reviewer can reach by naming one
  category on every changed line.
- **Right line, wrong category:** false positives that sit on a planted line.
- **Anchor accuracy:** mean signed line offset, mean absolute line offset, and
  the fraction of matched findings within the tight line tolerance.
- **Severity calibration:** exact severity-match rate plus mean absolute ordinal
  error using `info < minor < major < critical`.

## Fixture layout

| Fixture | Label | Expected review behavior |
| --- | --- | --- |
| `missing-await` | correctness / major | Flag the dropped `await` near `src/order.ts`. |
| `missing-await-flush` | correctness / major | Flag the dropped await before the buffer save completes. |
| `missing-await-moved-file` | correctness / major | Flag the await lost while the file moved. |
| `missing-await-no-newline` | correctness / major | Flag the dropped await on a last line with no final newline. |
| `off-by-one-boundary` | correctness / major | Flag the excluded boundary page near `src/window.ts`. |
| `off-by-one-slice` | correctness / major | Flag the decremented slice end that drops the final page item. |
| `sql-injection` | security / critical | Flag string interpolation in the SQL query. |
| `sql-injection-like` | security / critical | Flag interpolation of the search term into the LIKE query. |
| `sql-injection-second-hunk` | security / critical | Flag the interpolated region in the second hunk, at its new line number. |
| `resource-leak` | performance / major | Flag the removed file-handle close. |
| `resource-leak-timer` | performance / major | Flag the shutdown callback that no longer clears the interval. |
| `deleted-null-check` | correctness / major | Flag the removed null fallback. |
| `deleted-null-check-config` | correctness / major | Flag the removed log-level default fallback. |
| `tautological-test` | tests / minor | Flag the assertion that can never fail. |
| `tautological-test-added-file` | tests / minor | Flag the self-comparison in a new file. |
| `cross-file-signature-mismatch` | correctness / major | Flag the caller still passing seconds after the helper changed to absolute milliseconds. |
| `clean-deleted-file` | clean control | Produce no findings. |
| `clean-error-message` | clean control | Produce no findings. |
| `clean-refactor` | clean control | Produce no findings. |
| `clean-rename` | clean control | Produce no findings. |
| `clean-jsdoc` | clean control | Produce no findings. |
