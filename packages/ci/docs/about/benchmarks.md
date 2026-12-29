---
title: "Benchmarks"
description: "Compare the wait for a failure, the time to finish CI and the time to check a local edit."
---

## Which time matters?

- **Time to the first failure.** We simulated different orders for the same
  checks. [See how we measured the wait](../predictive-benchmark.md).
- **Time to finish CI.** We ran real commands across several commits. Compare the
  [SDK integration](#tinycloud-sdk) with your own runner and checks.
- **Time to check the next edit.** The WhatsABI experiment kept a worker
  running between edits. It excludes startup and online tests.
  [Preview a T3 Code merge](../getting-started/affected.md#preview-a-t3-code-merge)
  to see which web unit tests an edit selects without running them.

[Measure your own repository](../getting-started/quickstart.md) before using
these numbers to estimate your savings.

## When two cache hits save little time

In [two local test repositories](https://github.com/smithersai/smithers/tree/main/packages/ci/benchmarks/results/2026-12-16-local),
the development build reused both documentation changes and reran the check
on an input edit. All six pairs passed. A one-line grep check took 0.57 s
in total without caching and 4.33 s with caching. A compression test took
6.81 s and 6.76 s respectively. Recording the changed input used up most of
the time saved on the two hits. These small examples show why it helps to
compare total time alongside the cache hit count.

## TinyCloud SDK

The [SDK integration](https://github.com/roninjin10/js-sdk/pull/2) uses the
Smithers scheduler and artifact cache with a Bun runner built for this
workspace. Each of 100 consecutive merges was checked twice on GitHub-hosted
Ubuntu 24.04 after warming its first parent.

| Configuration                                  |    Mean |  Median |     p95 |
| ---------------------------------------------- | ------: | ------: | ------: |
| Turbo on x64, serial Web tests                 | 196.1 s | 158.8 s | 390.6 s |
| Smithers on Arm64, up to four Web test workers |  37.4 s |  13.2 s | 117.7 s |

All 15,030 Web test-file outcomes agreed. Smithers ran 5,503 files and reused
9,527. The experiment reran the full Web suite on all 64 merges with reuse
to verify the results. An optional credentials file was skipped on every merge.

The clock included frozen install, builds, lint, compatibility checks and
Web unit tests. It excluded runner setup, checkout, queueing, parent warmup,
verification reruns and browser tests. CPUs, compilation settings and worker
counts differed. The 5.25× ratio compares these two complete configurations.
It cannot tell you how much time the default CLI cache alone will save.

[See each merge](https://github.com/roninjin10/js-sdk/blob/8076bbbedff3c44ff2bbb0b541c5338492bda1c8/benchmarks/pr-2/latest/timings.csv)
or [reproduce the analysis](https://github.com/roninjin10/js-sdk/tree/8076bbbedff3c44ff2bbb0b541c5338492bda1c8/benchmarks/pr-2/latest).
The SDK’s trusted worker reuses offline results. Keep credentialed and
network-dependent checks running separately. Use release settings to build
artifacts for publication.

### With the default runner

`smithers-ci setup --bun` moves the SDK from Turbo to the default runner. On
December 28, 2026 we ran the SDK's workspace job on
[165218f](https://github.com/TinyCloudLabs/js-sdk/tree/165218fdb09a7aef6ba8014ecfb011cb1c876158)
both ways, with frozen installs. Each pair shared one container with 4 vCPUs,
and each side started with empty caches. Turbo ran on Bun 1.3.14 and Node
20.19.4. The migrated job ran on Bun 1.4.5 and Node 26.15.1.

| Build and lint the workspace |   Turbo | Smithers |
| ---------------------------- | ------: | -------: |
| Pair 1, empty caches         | 642.4 s |  392.2 s |
| Pair 1, nothing changed      |  38.8 s |  229.0 s |
| Pair 2, empty caches         | 693.3 s |  358.9 s |
| Pair 2, nothing changed      |  39.5 s |  231.1 s |

Smithers builds and lints in one run, and Turbo in two. **Repeating the job on
one machine is slower with Smithers.** Nothing confines these builds, so a
build that another task waits for runs each time. The SDK's workflows keep no
Turbo cache between runs, so its CI starts with empty caches.

These runs came before a correction to the generated tasks, which now count
each package's sources. One unpaired run with it took 322.7 s, then 183.4 s.
On a slower container the first of those took 770.4 s.

## Warm local checks on WhatsABI

Across five [WhatsABI pull requests](https://github.com/smithersai/smithers/tree/main/nix/whatsabi), a clean TypeScript build and offline Vitest run averaged **2,883 ms**. After warming the worker on each change’s parent, the same validation averaged **230 ms**. The ratio of total times across [15 pairs](https://github.com/smithersai/smithers/blob/main/nix/whatsabi/results.jsonl) was **12.56×**. Each pair compared all 122 output paths and hashes, test names and outcomes.

The experiment ran on an Apple M3 Max with Node 26.5.0. It excluded checkout, installation, worker startup, parent warmup, packaging and online tests. The latest revision ran 83 tests and skipped 82. Keep the original online checks enabled.

## Time to first failure

The [predictive benchmark](../predictive-benchmark.md) uses [recorded jobs from 18 repositories](https://github.com/smithersai/smithers/tree/main/packages/ci/benchmarks) to simulate different check orders. It cannot establish a speedup in production. Live CI keeps every required check.

## Recording overhead (`smthrs-observe`)

On Linux x86_64 and aarch64 with kernel 5.19 or newer, `smthrs-observe`
uses seccomp user notifications. The [build script](https://github.com/smithersai/smithers/blob/main/packages/smithers/build/build-cli/scripts/build-observe.mjs)
excludes strace-only entries from the [shared list of calls](https://github.com/smithersai/smithers/blob/main/packages/smithers/build/build-cli/src/internal/RecordedCalls.ts)
and filters the rest by the architecture’s available syscall numbers.
Check the recorder reported by your run.

The [recording benchmark](https://github.com/smithersai/smithers/blob/main/packages/ci/test/replay/RecordCost.benchmark.test.ts)
compares steps with no cache hits. Its test thresholds are 1.20× baseline
wall time and 1.30× CPU time. On a shared Linux host on November 21, 2026,
the dense file-reading case exceeded the CPU threshold in all eight rounds.
Median ratios ranged from 1.46× to 1.57× for CPU and 1.01× to 1.08× for wall
time. This case remains an expected test failure. Measure both recording
cost and time saved by hits on your own workload.

## Comparing results

Check the job and commit counts, failures, skips and mismatches before
comparing elapsed time. Matching failures do not establish that CI passed.
Report raw times for partial runs. For untrusted repositories, explicitly
start the [Cloudflare Container helper](untrusted.md) from a trusted
Smithers checkout. Local replay runs on the machine that launches it.
