---
title: "Predictive CI"
description: "Run likely failures first. Learn what progress means while the remaining checks run."
---

When you change a file, which check is most likely to fail? Smithers uses your
changes, dependencies and past failures to answer that question on your machine.
It runs likely failures early so you can start fixing them sooner.

**A failure shows up as soon as the check reports it.** A passing result takes
longer. Smithers waits for every required check and verifies that your checkout
didn’t change.

{{classifier}}

## Select individual Bun test files

In a trusted Git checkout, preview the test files for a change. Use the last
verified commit or the merge base of a pull request for `--base`. It defaults
to `HEAD^`. Include the base in shallow checkouts.

```sh
smithers-ci predict bun --base origin/main --json
smithers-ci predict bun --base origin/main --run
smithers-ci predict bun --base origin/main --run --audit --json
```

This is an opt-in statistical check. **A passing selection can miss a failing
test.** It leaves required `smithers-ci check` jobs, evidence gates and result
caches unchanged. Use a full run periodically and for required verification.
An audit runs the predicted skips separately and exits with failure if either
batch fails. A green selection followed by a red audit records `falseGreen:
true`. For an estimate of the miss rate, audit a random sample of pushes.
Count false greens among audited pushes and separately among pushes with a
failure. A failing process may also indicate a setup or runner problem.

Smithers scores each discovered test file using the changed paths and the
shortest import path to the change. This includes staged, unstaged and
untracked files. It reuses parsed imports by content, resolves them against
the current tree, and never starts Bun with an empty list. Computed imports,
deleted inputs, external data, runtime state and test order can escape this
analysis. The score measures selection priority. Interpret it as a failure
probability only after independent calibration on representative data.

- The default structural score cutoff is `0.95`. Raise `--threshold` toward
  `1` to run fewer files. Edited tests and mandatory file targets always run.
  Set the threshold to `0` or use `SMITHERS_PREDICTIVE_CI=off` to select all
  discovered files in scope.
- For a fitted classifier, pass `--model FILE --threshold NUMBER`. Use a
  verified `predict train` export trained on file paths. Choose its cutoff on
  earlier data. The command checks the model digest and keeps the experiment
  separate from the live job model. It does not require a shadow period.
- By default, each package runs `bun test` with explicit relative file paths.
  Up to three packages run concurrently. Use `--targets packages/core,packages/cli`
  to restrict the plan to specific package directories. This can come from a
  task runner's affected package list.
- `--package-scripts` restricts discovery to supported Bun commands. It handles
  simple `bun test` scripts with timeout, conditions, parallelism, isolation,
  failure output and a `src` scope, plus `bun run path/to/test.ts` wrappers
  that accept file paths. Inspect the preview before enabling execution.
  Unsupported scripts, lifecycle hooks and non-test tasks require separate
  checks. A wrapper must honor the file arguments it receives.
- `--json` reports scores, distances, reasons, import reuse, elapsed times
  and batch results. Test output goes to standard error. A prediction never
  produces a cache hit or writes a passing result for a skipped test.

For repeated in-process analysis, use `Predictive.selectBunTests` with a
repository-relative source map and reuse a `Predictive.BunGraphCache` map.
Use one cache per repository. Each call checks the snapshot for new or removed
paths and changes to package, TypeScript and Bun configuration. Smithers reuses
unchanged import edges and scores the current diff again. It also follows
literal file reads and simple helpers such as
`const read = name => fs.readFileSync(path.join(__dirname, name))`.
Computed paths can still escape detection. A predicted skip never counts as a
passing test.
`Predictive.bunChange` produces the matching file candidates for training.
Record only observed file outcomes, using the candidate's path, project,
rule, impact and graph distance. Exclude unfinished jobs at each cutoff.

## Select individual Jest suites

For a trusted checkout with Jest installed in the root package, let Jest
discover the suites. Smithers uses the resulting list, including custom
`testMatch` and ignore patterns, and scores the import graph at file level.

```sh
smithers-ci predict jest --base origin/main --run --json
smithers-ci predict jest --base origin/main --threshold 0.95 --run --audit
```

For a preview, supply an existing list. Generating the list runs project
configuration. The preview itself reads files without starting Jest.

```sh
node node_modules/jest/bin/jest.js --listTests --runInBand --json > .git/suites.json
smithers-ci predict jest --base origin/main --test-list .git/suites.json --json
```

Use a fresh list from the current checkout. Paths may be absolute or
repository-relative. The CLI accepts JavaScript and TypeScript suites and
starts the local Jest CLI with `--runTestsByPath`, `--ci`, `--runInBand`,
`--forceExit` and `--coverage=false`. Retain the full coverage job separately.
A partial suite cannot establish repository-wide coverage. A test that reads a
fixture or documentation dynamically can fail without a static import path.

The same audit, model, threshold and kill switch options described for Bun
apply. For in-process analysis use `Predictive.selectFileTests` with
`jestSuites` set to the list of repository-relative suite paths. This keeps
Playwright specs outside the candidate set when Jest excludes them.

## Narrow typechecking and lint

Use the opt-in planners from `smithers-ci` when one shared check still runs
across the whole repository. They do not run commands or write cache entries.
Use all changed paths since a verified base, including deletions and both
sides of renames. Keep required checks and periodic full runs.

```ts
import { Predictive } from "smithers-ci"

// files maps repository-relative paths to the current file contents.
// Include every package.json, including the root manifest.
const types = Predictive.selectWorkspaceChecks({ files, changed, script: "typecheck" })
const lint = Predictive.selectCheckFiles({
  files,
  changed,
  include: ["**/*.{js,cjs,mjs}"],
  invalidate: ["**/eslint.config.*", "rules/**"],
  exclude: ["docs/**/*.md"]
})
```

For a Bun or npm workspace, `packages` lists owners and transitive consumers
that declare the script. For Turbo, append one `--filter=<name>` argument per
package to the usual command. Keep Turbo's prerequisite tasks. The planner
reads the root `workspaces` array or `workspaces.packages` and follows declared
dependencies, including peer, optional and development dependencies.

For an independent lint rule, `files` lists individual paths. Replace the
repository path with `--` and the returned paths as separate arguments. List
all shared configuration inputs under `invalidate`. Only exclude files that
cannot affect the check.

Both planners check shared inputs before applying exclusions. For example,
a change to `tsconfig.base.json`, `pnpm-workspace.yaml` or `npm-shrinkwrap.json`
keeps the full command even when an exclusion matches the file. Include
project-specific lint configuration under `invalidate`.

For either planner, `all` keeps the original command and `skip` omits just
that check. Never turn an empty selection into an unfiltered invocation.
Undeclared imports, generated inputs and repository-wide lint rules can
invalidate a prediction. Audit with the full command before relying on it.

### Incremental TypeScript

For a Turbo typecheck, pass every workspace manifest, the root Turbo config,
all TypeScript configs and their local bases in `files`. For example, the
following keeps the original task and its prerequisite builds.

```ts
import { execFileSync } from "node:child_process"
import { Predictive } from "smithers-ci"

const script = "typecheck:tsc"
const filters = Predictive.turboTypecheckFilters({ files, changed, script })
if (filters !== undefined) {
  execFileSync("turbo", ["run", script, ...filters], { stdio: "inherit" })
}
```

An empty array runs the full task. Only `undefined` skips it. TypeScript
project references, paths, files, includes and inherited local config
inputs add consumers to the package graph. Changes to declaration files,
compiler settings and shared inputs keep the full run. Keep Turbo's input
hashes complete too. Use `--force` when Turbo cannot track a dependency
and for periodic full checks. A filter alone cannot invalidate a task cache.

Keep `tsc -b` intact so TypeScript manages reference order and incremental
builds. Preserve the worker's outputs alongside its build info. On trusted
persistent workers, replace the arguments of a standalone
`tsc -p tsconfig.json --noEmit` without project references with
`Predictive.incrementalTypecheckArgs({ project: "tsconfig.json", environment, stateDirectory })`.
Give each worker its own writable state directory and use a stable working
directory. Include the repository, compiler version, platform, lockfile
and effective configuration in the environment identity. Leave either
identity or directory empty to run without adding incremental flags.
TypeScript still checks the project on each invocation.

Keep a full check for implicit inputs such as generated files, installed
presets, cross-package relative imports and custom project layouts. The
planner predicts work and never certifies a passing result.

## Reuse a prepared Bun or npm workspace

On the same trusted worker, keep a record of the last successful installation.
`Predictive.workspaceInstallKey` lets source-only commits share that setup.
Pass a complete snapshot with file identities that include mode and content,
such as Git tree entries. Use the same representation on every call.

```ts
const key = Predictive.workspaceInstallKey({
  files: snapshot,
  manager: "bun",
  environment: JSON.stringify([repository, imageDigest, platform, bunVersion, installCommand, settingsDigest]),
  extraInputs: ["native/**", "tools/postinstall.ts"]
})

if (!key || key !== worker.installedKey || !worker.hasIntactDependencies()) {
  worker.installedKey = undefined
  await worker.install()
  worker.installedKey = key
}
```

The key covers workspace manifests, lockfiles, package manager and compiler
settings, patches, scripts, actions, Husky hooks and native binding manifests.
Include all other inputs to lifecycle scripts, local dependencies and generated
files in `extraInputs`. Use a clean install when those inputs are unknown,
outputs can be mutated, or a trust boundary changes. Keep credentials outside
the key. Never share mutable dependency directories between concurrent jobs.
Always run the selected checks. This prediction gives no test result.

## Rank Blood tests

Put Blood 0.0.30 on your PATH and install the project's dependencies. From a
trusted workspace, rank the tests affected by a change. Repeat `--changed` to
list paths, including deletions, or use `--base REF` for a Git comparison.

```sh
smithers-ci predict blood --changed src/limit.blood --json
blood test --list
smithers-ci predict blood --changed src/limit.blood --trace clamped --json > ../prior.json
```

The first command checks the workspace and asks the compiler which tests
reach a changed file. Two tests in one file can have different distances.
An unavailable reachability result, manifest change or other non-source
input keeps every test mandatory. Use the ranking to order work. Keep
running all required checks.

Only `--trace` executes tests. Repeat it with exact, unique names from the
listing. Run it in an isolated checkout without credentials. A failing trace
exits 1 and keeps the report. The VM saves the last 256 events in `history`.
When `truncated` is true, counts from that history are lower bounds.

For full function and branch counts, build the
[coverage compiler](https://github.com/smithersai/smithers-blood/tree/main/packages/blood#collect-whole-run-coverage)
and put its `bin` directory first on PATH before collecting the baseline.
In `evidence.traces[].coverage`, each function has an ID, a symbol, event
and call counts, and a list of edges with source block, target block and
hit count. Zero hits identify untaken edges in the compiled test. IDs and
block numbers are local to this build. A missing inventory means the compiler
did not supply whole-run counts.

With this inventory, `Predictive.bloodProfile` sums events, calls and branch
destinations by symbol across the entire run. Steps and returns per symbol
still describe the saved history. Keep the original evidence to distinguish
edges that share a destination. The symbol map also records complexity,
callers, callees and declared contracts, effects and ownership markers.

On a later commit, use the earlier report as coverage evidence. To score a
report from the [native Blood plugin](https://github.com/smithersai/smithers-blood/tree/main/packages/blood)
without invoking Blood, use `--data`.

```sh
smithers-ci predict blood --base HEAD^ --baseline ../prior.json --json
smithers-ci predict blood --data ../native-report.json --json
```

The classifier uses the fraction of previously observed functions in changed
files when their names and paths still match uniquely. The baseline must
have completed before this prediction on a different revision with the same
compiler and target. The current test outcomes and traces stay out of the
score. Use `--profile FILE` to attach a matching Blood machine profile for
inspection. Entry timing and allocation counts describe the whole entry.

Both implementations emit `smithers.blood.v1` evidence. The TypeScript CLI
scores it using the local predictive store in shadow mode by default. Store
reports privately because they include test names, paths and symbols.

### Train a Blood classifier

Compare a static model with a model that also sees a previous passing VM
trace. Both the TypeScript API and the native Blood CLI use the same JSON
documents. The [Blood benchmark](https://github.com/smithersai/smithers-blood/tree/main/bench)
includes a pinned regression dataset, the feature extractor and portable weights.

```sh
smithers-ci predict blood fit < dataset.json > fit.json
smithers-ci predict blood infer < model.json
```

Pass `Predictive.fitBlood` a `smithers.blood.dataset.v1` document with a
nonempty `objective` string and two nonempty arrays, `train` and `test`. Each
example has `x` (18 numbers between zero and one inclusive) and `y` (1 for
an assertion failure or 0 for a pass). Include both outcomes in training.
Split by revision before training. Keep every test from a revision on the
same side and reserve the newest revisions for evaluation.

To prioritize the first failure, arrange the training examples by revision
and add `rankGroups` to the dataset. For example, `"rankGroups": [3, 2, 1]`
groups six training examples into three revisions. The positive integer
counts must cover exactly `train`. Leave the evaluation examples out of the
counts. Omit the field or pass `null` to fit each example independently.

For each revision with both outcomes, the trainer compares every failing
test with every passing test and gives the revision equal weight. Include
at least one such revision. It then calibrates the scores using all training
outcomes, including revisions where every test passed or every test failed.
For the [edit relevance model](https://github.com/smithersai/smithers-blood/blob/main/bench/BLOOD.md#ranking-the-first-failure),
use the `editRelevance.v1` feature order at training and inference. Its
18 values describe the overlap between an implementation edit, the prior
test and the code that test executed. Mixing feature orders can give a
plausible score for the wrong inputs.

The output has `staticOnly` and `withTraces` results. Each includes weights
starting with the intercept, probabilities in test order, Brier score and
log loss. Lower scores indicate better probability estimates. The first
model uses the nine static columns. The second uses those same columns plus
nine VM measurements from the prior revision. To compare all three models,
fit the frozen history matrix and the whole-run matrix separately. Use the
same static inputs, labels and test order in both runs. The
[paired comparison](https://github.com/smithersai/smithers-blood/blob/main/bench/BLOOD.md)
checks both fits and exchanges the models between the two implementations.

For `Predictive.inferBlood`, pass a `smithers.blood.model.v1` document with
the same `objective`, either set of `weights` and an array of 18-number
vectors in `rows`. In both documents, set `schema` to the document name.
Use the benchmark's column order and scaling. The commands read one JSON
document from standard input. They leave live scheduling and the local
predictive store unchanged. The benchmark estimates risk when reverting a
fix with its regression tests in place. Measure forward failures in your
own repository before using those probabilities in CI.

## What changes in a live check

In trusted Smithers workspaces, Predictive CI changes the order of ready jobs. Dependencies still run first, and normal cache rules
still apply. The classifier cannot waive a required job, even on local or
agent runs.

In a [simulation with four workers](about/benchmarks.md), the median time to a
new failure fell from 3m 47s to 1m 49s. The smaller difference for slow runs
(24m to 23m 32s at the 95th percentile) was within the margin of uncertainty.
We used the same history to tune the order.

## Run Predictive CI

The benchmark prompt pins a specific CLI version for cache replays.
For the classifier, use a Smithers source checkout or a build with `predict`.
From the [Smithers repository](https://github.com/smithersai/smithers), install
the workspace dependencies and check the command.

```sh
pnpm install --frozen-lockfile
node packages/ci/bin/smithers-ci.mjs predict --help
```

From a trusted Smithers workspace, use that executable in place of
`smithers-ci` below. Start collecting results on real changes.

```sh
smithers-ci check --shadow --json
smithers-ci predict status --json
```

Repeat the shadow check as you work. The JSON report lists actual outcomes in
`results`. When a plan is available, `predictive.shadowWouldSkip` lists what
the policy would have omitted, including heuristic suggestions before training.
Compare those labels with the failed checks.
A missing prediction leaves the regular run in place.

If you trained a model with `predictive-features-v2`, run
`smithers-ci predict train` again before evaluating it. The preview now uses
`predictive-features-v3` and rejects weights trained on the old inputs.
If your code checks `FEATURE_VERSION` or `FEATURE_COUNT`, update those checks
for v3 and 51 features. The previous model used 48. If you map
every `FeatureName`, add `prior_target_failed`, `target_transition_rate`,
and `surface_affinity` at indices 48, 49, and 50 respectively.

After collecting a history of passes and failures, train the local model.
Retrain after collecting more results. Evaluate it before relying on its
recommendations.

```sh
smithers-ci predict train
smithers-ci predict evaluate --holdout 0.30 --json
smithers-ci check --shadow --stage pr --json
```

To see progress in the terminal, run the command without `--json`.

```sh
smithers-ci check --predict --stage pr
```

Look for the line starting with `Predictive`. It tells you whether Smithers
sent priorities to the runner or why it fell back to the usual order. Both
`--shadow` and `--predict` keep all required checks enabled.

## Read the early signal

{{early}}

You can have your agent wait for **at least 75% of predicted risk checked**
with no failures before starting its next task in a separate worktree.
Leave CI running on the original checkout. Editing it invalidates the result.
If no progress message appears, wait for the final result.

Imagine two checks. Smithers estimates that the first is three times as
likely to fail as the second. Give the first check three points and the
second one point. When the first passes, three of four points are covered.
That is 75% of the predicted risk, even though only one of two checks is done.

The terminal reports progress at 25%, 50%, 75% and 90%. Each passing or cached
check counts once. If a check crosses several thresholds, you see the highest
one. After the first failure, progress messages stop and verification continues.

[In the simulation](predictive-benchmark.md#early-confidence), 342 runs reached
the 75% mark with checks still outstanding and no failures. Three failed later.
Only the final result tells you whether your change passed.

## How prioritization works

A local model combines gradient-boosted trees with rules for changes that
have little history. For example, a change to an exported function may
reach a test through a re-export in another package. Smithers checks
declared inputs, dependencies, workspace package exports and static imports
for that connection. The report can suggest individual test files. The live
command sends check labels to the runner and leaves test partitioning to the
build system.

The analyzer uses a lightweight syntax scanner for TypeScript. It estimates whether an edit affects comments, types, exported
signatures or runtime code. It follows imports up to eight edges, with a
default budget of 2,500 files. This is a heuristic. It does not run the
TypeScript type checker or Vite plugins. Aliases, generated modules, runtime
loads and incomplete graphs can hide dependencies. An absent path cannot
prove a test is safe to omit.

Priority also reflects a check’s historical failure rate and up to ten recent
results, with more weight on the last one. When a test directly matches the
change and imports an edited symbol, its model score can outweigh unrelated
past passes. Their influence halves every seven days. The scheduler favors shorter
checks and promotes immediate dependencies that can unblock likely failures. The
`schedulingPriority` is separate from the model probability and the thresholds
used to simulate skipping. Required safety checks come first. The runner
accepts at most 100 priority hints within a 16,000-byte budget. Actual order
also depends on readiness, caching and worker availability.

In live JSON, `snapshotMs` measures source extraction separately from
`predictionLatencyMs`. Changes touching more than 64 paths bypass live
analysis, as do extraction errors. The regular checks still run. After
upgrading, run `smithers-ci predict train` to rebuild an older model for
the new feature schema. Existing observations can still be used. New shadow
runs capture the additional signals.

The default store in a Git checkout is `<git-dir>/smithers-ci/predictive`.
It contains changed paths, labels, outcomes, durations, model data and
verification records. Treat it as repository data. Use `smithers-ci predict disable`
to turn off predictive ranking, or omit the predictive flags for ordinary
verification. Use `smithers-ci predict enable` to undo that setting.

### Keep history on short-lived runners

A fresh CI checkout starts with an empty store. In a [replay of 18 projects](https://github.com/smithersai/smithers/blob/main/packages/ci/benchmarks/results/2026-12-25-history-portability/README.md),
the median simulated time to the first newly failing check on four workers
was 110.5 seconds with restored history, 205 seconds with an empty store and
235 seconds in the usual order. These times exclude startup, scoring, training
and copying.

Save `observations.jsonl` after each run. Run `smithers-ci predict train` to
create `model.json` and save it too. Running `check --predict` alone does
not train a model. Restore both files before the next check. Together they
reproduced the original order on all 565 changes in the replay. Either file
alone helped at the median.

Restore the repository's trusted `config.json` if present. Without it the store
uses default settings. To keep prediction disabled on a fresh runner, restore
the disabled configuration or run `smithers-ci predict disable` before the check.

- **Copy only between runs of one repository that you trust.** Whoever writes
  the store influences the order. It cannot skip a required check.
- **Copy whole files, with no check running.** The next append keeps a complete
  final JSON object and discards a torn final line. Malformed interior lines
  remain errors.
- **Separate copies don't merge.** Local writers serialize updates to the same
  file. Saving independent copies to the same destination can lose observations.

## Evaluate a recorded history

Use one repository per file. Supply one JSON object per observed target per
run. The example below records a check that failed on its only attempt.

```json
{
  "commit": "a12bc34",
  "at": 1796000000000,
  "completedAt": 1796000003200,
  "runId": "build-42",
  "target": "//web:test",
  "project": "web",
  "files": ["web/cart.ts"],
  "attempts": [false],
  "failed": true,
  "flaky": false,
  "durationMs": 3200,
  "graphDistance": 0
}
```

Use Unix milliseconds for the run start (`at`) and completion (`completedAt`).
Without completion times, exclude overlapping runs before importing. The
evaluator otherwise assumes the last timestamp in each run marks completion.
Use the same run ID for all targets in a run and a distinct ID for each rerun.
A passing attempt is `true`. A mix of passes and failures sets `flaky` to `true` and `failed` to
`false`. Omit unexecuted jobs and cache hits. Use `-1` for unknown graph distance.
Carry forward mandatory-check metadata with `mandatory: true` where known.

```sh
smithers-ci predict evaluate --data observations.jsonl --holdout 0.30 --json
```

### Extract historical impact and run paired comparisons

Run these commands from a checkout with the relevant commits and their
parents. `impact` inspects committed files. Use `score` for local edits.
By default, enrichment reads each commit's tracked
`.smithers/target-index.json`. If you supply `--target-index-dir`, use a
separate `<full-commit-id>.json` generated at each revision. A single
`--target-index` is only for inspecting one revision with `impact`. Do not use
today's graph to describe an older run. Review the unresolved count before
interpreting results. For multi-commit changes, record the comparison revision in
`baseCommit`. Without it, enrichment assumes the first parent. A commit
cannot reconstruct uncommitted edits. Existing live impact evidence is
preserved.

```sh
smithers-ci predict impact --commit HEAD --json
smithers-ci predict enrich --data observations.jsonl --out enriched.jsonl --json
smithers-ci predict compare --baseline observations.jsonl --candidate enriched.jsonl --holdout 0.30 --stage pr --json
```

The comparison fits the current algorithm twice, once on each input. It
checks that the runs, split, targets, outcomes and durations match. Both
models use cutoffs fixed before their holdouts. The full ranking metrics
assume all results are observed. They measure the share of task time needed
to reach the first failure and the failures found within fixed work budgets.
A newly failing check previously passed without a flaky retry. These metrics
describe the proposed order before the runner limits hints or schedules work.
The separate selection simulation retains checks with a recorded failure in
the available 56-day window and hides omitted results from future decisions. Its cost estimates exclude source extraction and history loading.
Offline analysis can inspect changes above the live path budget.

Training with `--data` requires a new `--out` file outside the live store.
The CLI labels these exports as imported and refuses to install them for
live ranking. Training without `--data` uses the checkout's own history.

The evaluation fits the model and chooses cutoffs on earlier runs, then
simulates the policy on the newest 30%. Examine the PR stage's missed failing
runs, individual failures caught, share of targets skipped and simulated
compute savings together. A run counts as caught if at least one of its
failures would have been selected. No failures means recall is unknown.

Simulated timings depend on task order, parallelism and historical durations.
They do not reproduce the full dependency graph, cache state, queue delays or
your invoice. A historical replay cannot authorize live skipping. The
[fast replay experiment](fast-mode.md) uses a separate model and may skip
targets in a replay.

## Interpreting the results

No live savings or cross-repository accuracy has been established. A replay
where every run fails may catch a failure on every run simply by selecting
nearly everything. Inspect individual misses and work avoided together.
Weekly and Facebook comparisons use separate cutoffs and describe this
sample only. The stage recall flag requires the stage minimum number of
failing runs and 95% Wilson lower bounds for both recall targets. It cannot
establish that recorded failures were genuine regressions.

`--predict` also keeps every required check. The local store
grows with recorded runs and has no automatic retention limit. A check that
cannot determine the diff may record an empty file list. Only complete
observations for every planned target count toward drift monitoring. Cached
or partial runs can leave drift status at insufficient data. Use
`smithers-ci check --shadow --no-cache` for full observations when practical.

From a source checkout, build this package and run
`node scripts/predictive-benchmark.mjs` in `packages/ci` to exercise it with
generated inputs. The published package omits this script.
Synthetic timing and accuracy results are engineering checks only. For real
multi-repository historical replay and isolated fresh paired execution against
binding release gates, see the [Predictive CI benchmark guide](predictive-benchmark.md).
