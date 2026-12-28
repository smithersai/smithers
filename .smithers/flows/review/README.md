# Review

`/review` turns a change into a page you read top to bottom. It reads your working copy (Git or jj), a commit, or a branch, reviews each file, has a second pass try to refute every finding, and writes an explanation with each diff at the point where it matters. Every line number on the page belongs to a named commit, or to uncommitted Git changes on top of one.

```sh
smthrs flow start review                                           # what you have not committed
smthrs flow start review --data '{"commit":"HEAD"}'                # one commit; "@-" in jj
smthrs flow start review --data '{"from":"main","to":"my-branch"}' # a branch
```

The page is written to `.smithers-review/walkthrough.html`. It is one file, needs no network, and opens from disk. Add `.smithers-review/` to `.gitignore`.

To lay a change out without calling a model, pass `"runReview":false,"narrate":false`. Files are then grouped by area, with configuration, tests and docs last.

The CLI and TUI run it where the repository holds `.smithers/flows/review`. The hosted app installs it in every workspace.

## Read the page

| On the page                              | What it tells you                                                                                                                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Reads b7e1… against 4c02…`              | The two commits the diff was read between. A branch can move; these cannot. For a branch, the second is where it forked.                                                                                                         |
| A linked commit                          | A GitHub remote held that commit at your last fetch, so the link opens it, at the exact file and lines when it stands beside one. A commit you have not pushed is named without a link. In the app, the link copies its address. |
| `src/auth.ts:42` in the prose            | A citation. It opens the diff at that line.                                                                                                                                                                                      |
| `2 of 14 line citations not in the diff` | The explanation named lines of a changed file that its diff does not show. Those are underlined. Finding a line shows where a sentence points, not that it is true.                                                              |
| `Copy all for an agent`                  | Every finding as Markdown, each with its file, lines and commit.                                                                                                                                                                 |

`j` and `k` move between files. `x` folds one.

## Read it again

Run the same review after more work and the page compares itself with the one it replaces. Each file is marked `same edit as last time`, `edited again` or `new since last time`. The same edits start folded, and **Only what moved** hides them. A file with a finding stays open. When nothing moved, nothing is folded.

An edit is recognized by its content, not its line numbers, so rebasing does not make everything look new. The comparison needs the same target: the working copy again, the same branch names, or a commit you amended when you name it `HEAD` or `@-` both times. A walkthrough committed to the repository is ignored, because its author could mark their own edits as read.

"Last time" means the last page written, not proof that you read it. A page whose explanation failed does not count. Findings are produced again for every file.

## How it runs

`review` is a registered `Flow.make("review", ...)` flow. `review/change` remains available for the focused child prompt.

Where `repo` holds `.jj`, `commit`, `from` and `to` are jj revsets, read without snapshotting the working copy: `commit` must name one commit, and a range diffs `to` against `fork_point(from | to)`. A jj workspace beside its repository has no `.git`, so this is the only way to review its commits. Otherwise they are Git revisions, and a range diffs `to` against the merge-base. Git reads a merge commit against its first parent; jj reads it against its merged parents, as `jj diff` does. Either way the revisions are pinned to commit ids once, and the repository's `.opencodereview/rule.json` is read from the commit's parent or the fork point, never from the change under review.

Run it through the normal app flow catalog or `smthrs flow start review --data '{"repo":"."}'`. The host supplies the engine, identity, permissions, filesystem, process launcher, model aliases, policy, and budget. The module exports implementations only; it does not start a service, create an engine, resolve credentials, or choose a budget. Review and verification use the host's `coding/review` seat; narration uses `coding/implement`. A run can name other seat ids with `reviewSeat` and `narrateSeat` in its input; the host resolves them. The coding host maps both roles; on the plain `smthrs` host, pin them with `SMITHERS_SEATS='{"coding/review":"sol","coding/implement":"opus"}'`. `smthrs runs output <run> result --format json` answers the completed run's typed result. For landing, set `SMITHERS_REVIEW_PROJECT_ROOT` to a separate, host-controlled workspace of the same repository, clean at `main@origin` and with its dependencies installed; a run reads only its own project's files, so it reviews the commit there. From the gated checkout run `node .smithers/flows/land/review.mjs --flow --rev <revset>`. This pins an approved reviewer directly and checks the committed run before writing a receipt.

A host without a checkout registers the rounds from `src/workflow/reviewFlow.ts`, `src/workflow/reviewActions.ts`, `src/review/preparedReviewOf.ts` and `src/github/comparisonSnapshot.ts`, which import no platform module (`tests/workflow/hostFreeRounds.test.ts` fails if one does), and supplies its own `PrepareReview` and `RenderWalkthrough`. The checkout-reading and file-writing implementations of those two live in `src/workflow/reviewHostActions.ts`.

`comparisonSnapshot` turns GitHub's comparison of two commits (`GET /repos/{owner}/{repo}/compare/{base}...{head}`, its `files` and whether it was cut at GitHub's file limit) into the same snapshot `loadReviewSnapshot` reads from git: a `range` review of `base..head` whose records match git's diff of the same change. A file GitHub sends without a patch is binary when it counts no lines, and is skipped as `patch_withheld` when it counts lines GitHub would not show. The repository's `.opencodereview/rule.json` is not read, because a comparison carries no file contents.

In a Git repository, `repo` may be a subdirectory: the review still covers the whole repository, and paths are relative to its root.

The typed result retains findings, coverage gaps, warnings, story and artifact receipts, the base and head commits as `target.revision`, and a `verdict` read from the post-verification review:

| `verdict`    | When                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pass`       | Status `success`, every finding verified, and none at `major` or above.                                                                                                                |
| `fail`       | Status `success`, every finding verified, and a `critical` or `major` finding stands.                                                                                                  |
| `incomplete` | Any other status (`skipped`, `completed_with_warnings`, `completed_with_errors`, `failed`), or findings left unverified (`verifier_error`, `verifier_skipped`, `verifier_incomplete`). |

`major` is the blocking threshold because the file prompt defines `critical` as "the merge must stop" and `major` as "a real bug users will hit"; `minor` and `info` are advice. A reviewer cannot make its own review incomplete: it answers only whether it reviewed the file and what it found, and the flow counts truncated and failed files. An outage, a failed file review or a verifier that could not rule therefore never reads as a pass, nor as a fault in the code. With `verify: false` nothing is verified, and findings count as the reviewer wrote them. Narration writes the story only, so a narrator failure marks the review `completed_with_warnings` without changing the verdict. A result stored before `verdict` existed decodes as `incomplete`. Its `ui: { kind: "html", title, html }` field uses the common authored result renderer: an isolated iframe in the embedded run card. Any other flow may return the same shape. Scripts cannot access the app, navigate the parent, submit forms, or fetch external resources. The generated walkthrough also remains a self-contained HTML artifact. When a page is too large for a run's result, the result carries a copy without drawn diagrams and syntax colors that names the full file.

Verification requires one explicit `keep`, `drop` or `demote` verdict per finding index. Missing or duplicate verdicts leave the affected findings unchanged, add `verifier_incomplete` warnings, and change a successful review to `completed_with_warnings`. Valid verdicts for other findings still apply. Walkthrough findings and their deep links use new-side line numbers in both unified and split diffs.

Each file-review prompt includes at most 60,000 diff characters. A longer patch receives a file-scoped `diff_truncated` warning naming the omitted character range. Its findings are retained, but the review completes with warnings and an `incomplete` verdict, the partial file is excluded from `filesReviewed`, and the walkthrough marks it as a coverage gap. An empty reviewer answer cannot turn the unseen suffix into a clean pass. The verifier sees at most 20,000 characters of each file, less when more than ten files have findings, cut around the findings it judges, with every gap marked. It also sees up to 60,000 characters of the files that have no finding, smallest first, because each reviewer reads one file and the answer can be in another. Files a review rule excludes stay out.

All repository reads and commands go through the caller's filesystem and process services. Cancellation interrupts model calls and host child processes. Timeouts preserve partial findings and visibly mark failed or unverified work. The host's exhausted budget prevents model calls; no private review billing or proxy exists.

The old standalone app, CLI, HTTP service, sessions, publishing, billing proxy and quiz are removed. Walkthrough RPC responses and the app expose sections only; historical database quiz data remains readable without affecting sections, and new writes store an empty legacy column. Recovery source: commit `2ad6fe2afcd2e45d81587b62f79d51b4ab02ae0d`, paths `apps/review/`, `.github/workflows/review.yml`, `.github/workflows/pr-review.yml`, and the former `.smithers/flows/review/flow.mdx`. Track migration and deferred product work in [#3388](https://github.com/smithersai/smithers/issues/3388).

`smthrs review <pattern>` remains the independent build-system verb for declared model-review targets.

Validation: `pnpm --filter @smthrs/review test` and `bun .smithers/flows/review/seeded-bugs/run.ts`. The deterministic seeded-bug baseline is preserved. `apps/tui/test/review-module-flow.test.ts` covers real TUI discovery, native host launch, completion and identical result/artifact HTML; its offline evaluator avoids provider calls and its native isolation helper must be installed. Tests use real discovery, registry loading, engine, git/jj and platform services; only model responses and explicit host-refusal/failure branches are injected. No percentage coverage claim is made by these receipts.

The Mermaid runtime is a committed, compressed resource measured with the flow closure. Regenerate after dependency updates using `node .smithers/flows/review/scripts/generate-mermaid-runtime.mjs`; verify with `--check`.

## Without a checkout

The package root, `@smthrs/review` (`rounds.ts`), is the rounds for a host with no checkout and no filesystem, such as a Worker. The host builds the change set from a GitHub comparison (`comparisonSnapshot`, then `preparedReviewOf`), runs `ReviewFiles` on it, and provides the agent's host, seats and budget to `layer`. Its walkthrough step renders nothing: the result carries the findings and the verdict, and `walkthrough.path` is empty. `tests/workflow/hostFreeRounds.test.ts` keeps everything the root reaches free of platform modules.
