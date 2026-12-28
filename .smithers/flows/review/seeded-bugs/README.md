# Review Seeded-Bug Eval

Twenty-one fixture repositories with known outcomes, used to measure the review
flow. Each fixture has a `base/` tree, a `head/` tree, and a `label.json`.
Sixteen plant one labelled defect; five are clean controls that should produce
no findings. Between them they modify, add, move and delete files, change two
hunks of one file, and change a last line that has no final newline.

Fixtures carry regular files only. `fixtureRepo.ts` refuses a symbolic link or
a git control file (`.git`, `.gitattributes`, `.gitmodules`, in any letter
case) anywhere under `base/` or `head/`. It also refuses a fixture, `base/`, or
`head/` directory that is itself a symbolic link. `fixtureRepo.test.ts` fails
the build if the corpus holds any of these.

Covered bug classes:

- `missing-await`
- `off-by-one-boundary`
- `sql-injection`
- `resource-leak`
- `deleted-null-check`
- `tautological-test`
- `cross-file-signature-mismatch`

`score.ts` is the deterministic scorer. It performs no I/O and calls no model:
it matches findings to labels by relative path, category, and line-anchor
tolerance, then reports recall, precision, F1, anchor accuracy, and severity
calibration. The category is required because the diff already shows which lines
changed: without it, a reviewer that writes "nit" on line 5 of every file scores
an F1 of 84.6% on the original sixteen fixtures. The scorecard also prints the
content-blind floor, the best F1 a reviewer can reach by naming one category on
every changed line. Compare a score with that floor, not with zero.

## What the gate measures

```bash
bun .smithers/flows/review/seeded-bugs/run.ts
```

This is the default run, and it is offline. Every fixture is materialized as a
real git repository, the real review flow runs over its real diff, and the
reviewing seat is `deterministicReviewer.ts` — a small pattern-matching reviewer
that reads the same per-file prompt a model reads and never sees `label.json`.

`baseline.json` is that run's per-fixture score, so a red gate means the
**pipeline** moved: diff ingestion, per-file fan-out, scoping, anchoring,
de-duplication, or the scorer's matching. It does not mean a model regressed,
because no model ran.

A record keeps the fixture's status and counts, one anchor per planted bug with
the line the review anchored to and the severity it assigned, and the path, line,
severity and category of every false positive. A finding that slides inside the
three-line match tolerance, or that keeps its line and drops from critical to
info, leaves the counts alone and still fails the gate.

| Exit code | Meaning |
| --- | --- |
| `0` | Every fixture matched the baseline, or a live run reviewed every fixture. |
| `1` | The run disagrees with the baseline. |
| `2` | Undecided: a bad flag, an unreadable baseline, a harness failure, or a fixture that `--live` or `--update` could not fully review. |

Re-record deliberately, and only when you can name what changed:

```bash
bun .smithers/flows/review/seeded-bugs/run.ts --update
```

## What the live run measures

```bash
bun .smithers/flows/review/seeded-bugs/run.ts --live
```

The same suite against real seats, credentialed the way the CLI is. Pick the
reviewer with `SMITHERS_SEATS='{"coding/review":"sol"}'` and set that provider's
key, such as `ANTHROPIC_API_KEY`. It spends real inference budget, writes a
timestamped report under `.report/`, and never touches `baseline.json`: a
model's score is not reproducible and must not gate a build. Its numbers belong
in `SCORECARD.md`.

A fixture with a file that failed or was cut short is listed with the reason and
left out of the score, and the run exits `2`. Do not quote that score.

`.report/` is gitignored; do not commit live run outputs.

## The unit suites

```bash
bun test .smithers/flows/review/seeded-bugs
```

| Suite | Covers |
| --- | --- |
| `score.test.ts` | Label validation, corpus integrity, scoring, and the baseline gate. |
| `deterministicReviewer.test.ts` | The offline reviewer's diff parsing and signals, and that it reads nothing but its prompt. |
| `fixtureRepo.test.ts` | Unsafe fixture entries, and isolation from inherited git variables. |
| `run.test.ts` | Flags, exit codes, unreviewed fixtures, and a run started from a git hook. |
| `review-seeded-bugs.eval.test.ts` | The fixed-suite adapter (`review-seeded-bugs.eval.ts`): lost executions fail their case, and interruption stops the review. |
| `security-completion-score.test.ts` | The live security evaluation's metrics. |
| `security-completion-cli.test.ts` | That evaluation refuses to start without both provider keys. |
| `security-reproduction.test.ts` | The SQL reproduction's child process and what it is denied. |

All eight are free and call no model.

## The live security evaluation

`security-completion.ts` reviews the vulnerable and fixed side of two SQL
injection fixtures with `SecurityReview`, and reproduces each flaw in SQLite. It
spends inference budget and runs under Node. See
[security review completion](../../../../packages/smithers/build/targets/docs/guides/security-completion.md).
