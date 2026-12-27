---
title: Check historical release and workflow evidence against generated cases
status: done
area: ci
owner: Codex
updated: 2026-12-27
links: [../../../../.smithers/flows/evidence/state/decision-proof.mjs]
---

# Historical evidence checks

Run the new historical suites with //:verifyLean and the existing state and CLI suites with //.smithers/flows:evidenceBindings. The three history
suites exercise registry and workflow responses through HTTP, CLI and MCP,
check repeated job attempts and incomplete replay histories, and measure the
work needed to rank retry samples.

Five additional Lean models cover identity, promotion, replay, retry attribution
and queue timing. The comparison tests run the actual readers on finite
examples. The proofs apply to the models under their input assumptions.

| Full historical revision | Coverage and limits |
| --- | --- |
| `74eade6388cb41194a0a46d655190c5e12650e7e` | Retry timer/case fuzz, original diagnostics and benchmark. Retry proof. Migration producer recovery remains uncovered. |
| `c62151dd4ea5d5b27323fc33032ac3e162110fc0` | Retry timer/case fuzz and original benchmark. Retry proof (288 cases). Build CLI producer tests remain uncovered. |
| `47d345a9ddfd58276fcdbd9a02316096985bbf9e` | 16,384 Lean comparisons and 512 generated replay histories, original stale-CI CLI tests, replay work budget. Replay/Decision proofs. |
| `32741963f1927ff5bda3815b688920bd635818e6` | Original 48-scenario benchmark and replay/attribution controls. Replay/Retry consumer proofs. CI cache producer gap. |
| `9f17e0d909f33d5365e162cb3623a50cd4ec74ad` | Original peer-attempt and push cancellation unit tests and benchmark. Workflow/Decision partial formal scope. External peer recovery producer gap. |
| `f1044d603e27b71f267df335cbe843e0e18e9136` | Retry file-resolution unit and generated tests. Retry contract. Formatting-only fix has no separate runtime semantics. lint not executed. |
| `0d245f0237bdc94e97348dfa3fa965f557c12b7b` | Original unit/generated required-failure tests, loopback MCP before-deadline failure propagation. Workflow proof. |
| `6b16826c077234ba5a7361a2f4c7c23c9c926174` | Original target time-share unit tests, retry generated tests and benchmark. Retry proof. Migration producer gap. |
| `5b83b36575c4ad81ffb0e6bea266b33a95578dc1` | Original revision-count unit tests, seeded decisions, CLI reconciliation and benchmark. Decision proof (2304 cases). |
| `cb06673aedc79d144cbb4d97716534c03e6ffa66` | Original workflow behavior tests pass. lint-only historical change. Lint unavailable. no invented runtime proof for syntax. |
| `7b12363cc0cf1e364685654c23534ba871b9092d` | Original cancellation units/seeded workflow checks, loopback CLI and generated queue uncertainty. Workflow/Queue proofs. |
| `15cff68f2ab176e4bfc3dd1b10d92b4af865d502` | 256 queue-boundary/order/attempt/completeness reads and original cancellation CLI controls. Queue proof (64 cases). |
| `c69c4347df331c70d223a575af2b193bd2a97c0b` | 28 tagged/exact mutation cases, four original validator tests, 512 promotion cases. Promotion/Identity proofs. Semver ordering not formally proved. |
| `be44ad8f6d9b1d240cae52b853cf06a5bb6c2f42` | 162 executable cases, identity negatives, real loopback CLI/MCP, 500-package rollout budget. Identity proof. |
| `28425d20f4f7a36d09f0c6ff6c30662dd940e4b4` | Original clock/TTL and rollback unit tests, real CLI reconciliation, seeded decisions. Decision freshness/rollback proofs. |
| `b0c52d0ccd97106a6ffe1d7b4d2a552e6c6c28fe` | 16 real HTTP status/header/body combinations, redirect controls, original Cloud routing tests. Identity Cloud proof. |
| `f2074c14b3ed59e654f64c77a6aa8924d8a9e964` | 100 generated roster boundary/identity cases, loopback failed dispatch CLI/MCP, original units. Workflow certification proof. |
| `dbe8cd35b0c316eb80a9d30d3fa1f2cbf60fca6b` | 100 roster boundary cases, fixed request count, original shared-budget tests. Workflow bounded first-page certification proof. |

Run the following checks from the repository root.

```sh
node --test .smithers/flows/evidence/state/state.test.mjs .smithers/flows/evidence/state/cli.test.mjs .smithers/flows/evidence/state/decision-proof.mjs .smithers/flows/evidence/state/history-regression.test.mjs .smithers/flows/evidence/state/history-workflow.test.mjs .smithers/flows/evidence/state/history-retry.test.mjs
node .smithers/flows/evidence/state/state-bench.mjs
```

The maximum 500-package rollout makes exactly 500 requests with at most six concurrent reads within 3000ms. Twenty maximum-size 1000-pair replays inspect exactly 20,000 baseline records within 1000ms. These measure local adapter scheduling/CPU, excluding external network latency. The maximum accepted 50,000-row retry shard must finish within 3000ms, retain four ranked examples, and reject a 50,001st row. Thirty-two generated multi-shard histories compare bounded ranking with a full-sort oracle under reversed ingestion order. Existing benchmark budgets are preserved.
