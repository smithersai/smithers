# Smithers product health

Download the **benchmark-observations** artifact from [Scheduled reliability](https://github.com/smithersai/smithers/actions/workflows/reliability.yml), extract it and open `product/product.html`. The file works offline. Select a gauge, expand a metric, or choose **Compare** and load an earlier `product.json`. Exported JSON also decodes as a Smithers Uphill feed envelope. The job never writes a repository feed.

## Run locally

Use the repository Node version in `.node-version`, pnpm from `package.json` and Bun 1.4.1. From a clean checkout of the commit you want to measure, install with `pnpm install --frozen-lockfile`. Run on an idle machine with room for the temporary replay stores. No service credentials, paid inference or live CI jobs are needed.

```sh
destination="$(mktemp -d)/report"
bun .agents/uphill/product/run.ts "$destination" "$(jj log -r @- --no-graph -T commit_id)"
```

The command verifies an empty jj working copy above the supplied commit. Local generation requires jj and verifies the revision again before writing the report. Keep the output outside the workspace. The directory must be new. Open `product.html` inside it. Alongside it are `product.json`, the agent scores, the CI replay summary and the raw scheduler measurements in `bench/result.json`. On the scheduled runner the last file comes from the preceding bench/gate step, outside the product directory. Only the same Actions job may pass that file as the optional third argument. The gate records a receipt with the revision, run, attempt, job, fixture definition and a run-specific hash of the originating host. A local run creates a new identifier and measures its own fixtures. A failed command or incomplete fixture set invalidates the run. Diagnose the first failing check and use a fresh output directory after fixing it. Keep old exports for comparison or remove the generated directory to clean up. No database or client migration is involved.

## What to improve

| Gauge | Workload | Goal |
| --- | --- | --- |
| Flow execution | [Production scheduler](../../../.smithers/flows/bench/README.md) with 64 serial or independent arithmetic steps, four slots and fresh SQLite stores | 5 ms per step in either batch, and 75 SQL statements and 5 write transactions per serial step |
| Journal | 1,024 validated events, fresh connection for playback | 0.5 ms per write or page at p95 and 10 ms for full replay |
| CI feedback | [Four-worker simulation](../../../packages/ci/benchmarks/results/2026-12-25-history-portability/README.md) over a frozen corpus, 565 held-out changes, 90 with a new failure | Match the recorded warm median of 110.5 s with both the restored and warm stores, and reproduce all orders after copying history |
| Agent behavior | [Scripted provider](../../../packages/smithers/agent/regression/README.md), production agent, in-memory engine | All cases pass for output handling, limits and tool use |

Execution and journal budgets are proposed optimization targets. At 5 ms of overhead per step, 100 serial steps spend half a second scheduling. The SQL target was set 18% below the 91 statements per step of the 64-step baseline at the time. A step then used 10 write transactions and now uses 6: take the step's lease, admit the attempt, finish it, return the lease, record the settlement and record the next dispatch. The last two are the ones to join. The journal goals budget half a millisecond for each durable write or page and 10 ms for a thousand-event read. They do not change any test threshold. Preserve ordering, ownership, output and every required check.

For time and SQL cost, points equal 100 × target / observed. For rates they equal 100 × observed / target. Scores round to integers, capped at 99 on a miss and 100 at the target. Gauges average the scores of their metrics with the same rounding rule. The execution gauge has included write transactions since 2026-12-28, so its score is not comparable with earlier reports. Opportunities show the unrounded category gain if only that metric reaches its target. The colors follow Uphill. A green metric can still have room to improve.

Timings use three warm runs after a cold run and a discarded warmup, each with fresh storage. The median of three per-run nearest-rank p95s keeps the runs separate. Expand the row for all three values. High spread flags a slowest value over 1.5 times the fastest and suppresses directional colors in comparisons. High host load means the one-minute system load exceeded available CPU slots after at least two warm runs. When either report has this warning, local timing differences stay neutral. Neither warning establishes statistical significance. Check timing changes on the same machine under comparable load. Compare shows raw changes relative to the imported run and percentage-point differences for rates. Version 2 checks CPU model and capacity, platform, runtime versions, fixture and replay definitions, baseline, corpus, scripted cases, expectations, scorer and targets. Production implementation changes remain comparable. Older reports still open offline. Generate a new baseline to compare with version 2. Changes in the machine load or runner configuration can still distort results.

Read **Potential gain** as points on the named gauge. A metric score of 40 leaves 60 points available. Reaching the target adds 20 points to a three-metric gauge or 15 points to a four-metric gauge. The largest gains appear first. Expand a row to see the suggested investigation and, for measured fixtures, all three warm runs on one scale. The vertical line marks the target. The table abbreviates write transactions per step as tx/step.

**Compare** shows the change in each gauge and counts improved, regressed, uncertain and unchanged measurements across the report. Expand a changed row to see both values at export precision. A high load warning applies to local timings only. SQL counts and transaction counts remain comparable under load. A gauge change is labeled uncertain only when a flagged measurement changes its score. **Clear** removes all changes and restores the previous metrics view.

The viewer rejects duplicate entries, inconsistent category averages, mismatched warm-run medians and implausible metric scores. Pass rates, counters and CI replays must match their scores exactly. Only sampled timings allow for rounding to the nearest nanosecond. A missed target that rounds to the target at export is marked with `>` or `<`. Different plausible scores for identical rounded values count as uncertain.

During comparison, choose **Regressions** to isolate measurements that got worse, including those that still meet their target. Select a gauge to narrow the results while keeping the active filter. The regression filter excludes uncertain changes. **All metrics** shows those changes and the reason for each warning.

The scheduler uses arithmetic actions and test filesystem boundaries. CI timing excludes transfer, queue and prediction time. The predictor was tuned on these public job histories. An agent pass means the loop met a scripted expectation. None of these metrics estimates active users or live model success.

## Evidence and troubleshooting

The restored-runner metric follows the [documented handoff](../../../packages/ci/docs/predictive-ci.md) by copying the observations and trained model before planning. The empty runner remains a control in the expanded metric. Moving from the old empty-runner metric to the restored metric changes the CI score, even with identical code. Verify transfer cost and failure latency in a live trial before claiming production savings.

- Inspect `replay-changes.json` for each public run ID, counts, order matches and first-failure times. The compact replay checkpoints each change, retains the verified prefix if a worker stops, lists incomplete repositories and removes temporary predictor stores as each process finishes. It runs up to four repository processes at once. This limit is independent of the four simulated CI workers.
- Inspect `agent-issues.json` for failed case names, error classifications and fields that differ from the scripted expectation. Raw messages and model responses stay out of the export.
- A rejected measurement means the receipt is missing or the run, revision, hardware or fixtures differ. Run both steps again in the same job. A failed replay or incomplete agent suite does not produce a scored report.

## Verify

```sh
pnpm exec vibelang --noEmit -p .agents/uphill/product
bun test ./.agents/uphill/product/report.test.ts
node --test packages/repo-targets/contracts/reliability-workflow.test.mjs
node .agents/uphill/product/browser.mjs "$destination"
```

The browser check uses Playwright Chromium. Install it with `pnpm exec playwright install chromium` or set `CHROMIUM_PATH` to an existing Chromium executable. It runs offline at 320, 390, 768 and 1280 pixels and checks ranking, charts, cell overflow, filtering, keyboard controls, export, comparison and recovery after incompatible files.
