# Smithers product health

Download the **benchmark-observations** artifact from [Scheduled reliability](https://github.com/smithersai/smithers/actions/workflows/reliability.yml), extract it and open `product/product.html`. The file works offline. Select a gauge, expand a metric, or choose **Compare** and load an earlier `product.json`. Exported JSON also decodes as a Smithers Uphill feed envelope. The job never writes a repository feed.

## Run locally

Use the repository Node version in `.node-version`, pnpm from `package.json` and Bun 1.4.1. From a clean checkout of the commit you want to measure, install with `pnpm install --frozen-lockfile`. Run on an idle machine with room for the temporary replay stores. No service credentials, paid inference or live CI jobs are needed.

```sh
destination="$(mktemp -d)/report"
bun .agents/uphill/product/run.ts "$destination" "$(jj log -r @- --no-graph -T commit_id)"
```

The jj example assumes the working copy is empty above the commit. For another checkout, supply its full commit ID. The directory must be new. Open `product.html` inside it. Alongside it are `product.json`, the agent scores, the CI replay summary and the raw scheduler measurements in `bench/result.json`. On the scheduled runner the last file comes from the preceding bench/gate step, outside the product directory. Only supply the optional third argument for that same run. A failed command or incomplete fixture set invalidates the run. Diagnose the first failing check and use a fresh output directory after fixing it. Keep old exports for comparison or remove the generated directory to clean up. No database or client migration is involved.

## What to improve

| Gauge | Workload | Goal |
| --- | --- | --- |
| Flow execution | [Production scheduler](../../../.smithers/flows/bench/README.md) with 64 serial or independent arithmetic steps, four slots and fresh SQLite stores | 5 ms per step in either batch and 75 SQL statements per serial step |
| Journal | 1,024 validated events, fresh connection for playback | 0.5 ms per write or page at p95 and 10 ms for full replay |
| CI feedback | [Four-worker simulation](../../../packages/ci/benchmarks/results/2026-12-25-history-portability/README.md) over a frozen corpus, 565 held-out changes, 90 with a new failure | Match the recorded warm median of 110.5 s on both runner types and reproduce all orders after copying history |
| Agent behavior | [Scripted provider](../../../packages/smithers/agent/regression/README.md), production agent, in-memory engine | All cases pass for output handling, limits and tool use |

Execution and journal budgets are proposed optimization targets. At 5 ms of overhead per step, 100 serial steps spend half a second scheduling. The SQL target reduces the checked 64-step baseline of 91 statements per step by about 18%. The journal goals budget half a millisecond for each durable write or page and 10 ms for a thousand-event read. They do not change any test threshold. Preserve ordering, ownership, output and every required check.

For time and SQL cost, points equal 100 × target / observed. For rates they equal 100 × observed / target. Scores round to integers, capped at 99 on a miss and 100 at the target. Gauges average three scores with the same rounding rule. Opportunities show the unrounded category gain if only that metric reaches its target. The colors follow Uphill. A green metric can still have room to improve.

Timings use three warm runs after a cold run and a discarded warmup, each with fresh storage. The median of three per-run nearest-rank p95s keeps the runs separate. Expand the row for all three values. High spread flags a slowest value over 1.5 times the fastest and suppresses directional colors in comparisons. High host load means the one-minute system load exceeded available CPU slots after at least two warm runs. When either report has this warning, local timing differences stay neutral. Neither warning establishes statistical significance. Check timing changes on the same machine under comparable load. Compare shows raw changes relative to the imported run and percentage-point differences for rates. It checks CPU model, platform, runtime versions, baseline, replay corpus, agent roster and targets. Changes in the machine load or runner configuration can still distort results.

The scheduler uses arithmetic actions and test filesystem boundaries. CI timing excludes transfer, queue and prediction time. The predictor was tuned on these public job histories. An agent pass means the loop met a scripted expectation. None of these metrics estimates active users or live model success.

## Verify

```sh
pnpm exec vibelang --noEmit -p .agents/uphill/product
bun test ./.agents/uphill/product/report.test.ts
node --test packages/repo-targets/contracts/reliability-workflow.test.mjs
node .agents/uphill/product/browser.mjs "$destination"
```

The browser check uses Playwright Chromium. Install it with `pnpm exec playwright install chromium` or set `CHROMIUM_PATH` to an existing Chromium executable. It runs offline at 320, 390 and 1280 pixels and checks filtering, keyboard controls, JSON export, comparison and recovery after an incompatible file.
