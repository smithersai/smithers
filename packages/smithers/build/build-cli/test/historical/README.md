# Build CLI regression tests

From the workspace root with dependencies installed, Node 26 and Lean 4.32.0 on PATH, run

```sh
node packages/smithers/build/build-cli/test/historical/run.mjs
```

The root `//:verifyLean` target runs the package's `verify:lean` script. Each file runs in a separate Node process. The suite enables explicit garbage collection. Set `SMITHERS_HISTORY_COVERAGE=1` to record coverage of loaded production modules. Transport tests bind to loopback and need no external services. Vitest coverage thresholds are unchanged.

Add each new `*.node.test.mjs` filename to [suites.mjs](suites.mjs) in alphabetical order.
Both the Lean runner and the repository test inventory check that list against the directory.
A missing registration or a deleted file fails the check.

## Historical scope

These tests check selected behavior from the following revisions. Mutation tests alter code in child loaders to check that assertions detect a change. The separate replay suite substitutes five original pre-fix files in memory, checks their digests and Git blob IDs against the recorded manifest and expects the corresponding production tests to fail. Other imports use the current workspace. Set `SMITHERS_VALIDATE_REPLAY_SNAPSHOT=1` when auditing the captured post-fix revision. Normal runs allow the production modules to evolve.

| Historical revision                                                                                    | New suite                 | Scope                                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------- |
| [`09b7961561`](https://github.com/smithersai/smithers/commit/09b7961561c1a21cd377f43540e33ca8aa711c93) | economics.node.test.mjs   | unit;seeded-fuzz;filesystem-persistence-integration;recovery-and-budget-model-proof;Lean-bridge         |
| [`11474812c8`](https://github.com/smithersai/smithers/commit/11474812c82d40f4ec5305c113d88481481d4ac8) | transport.node.test.mjs   | unit;seeded-native-stream-fuzz;real-loopback-HTTP-forced-GC-e2e;stream-model-proof;Lean-bridge          |
| [`4ae9ec5774`](https://github.com/smithersai/smithers/commit/4ae9ec57740f92e3c500b31e4c134e9ea8654588) | benchmarks.node.test.mjs  | unit;seeded-fuzz;parser-child-filesystem-e2e;grouping-model-proof;Lean-bridge                           |
| [`91bc85da0d`](https://github.com/smithersai/smithers/commit/91bc85da0d18e6ecd07efd5be75d5c1a0cfbe026) | diagnostics.node.test.mjs | unit;model-proof;Lean-bridge                                                                            |
| [`c62151dd4e`](https://github.com/smithersai/smithers/commit/c62151dd4ea5d5b27323fc33032ac3e162110fc0) | diagnostics.node.test.mjs | unit;invalid-boundaries;model-proof                                                                     |
| [`3e70c1de6d`](https://github.com/smithersai/smithers/commit/3e70c1de6d228d040a21af79b4f53e71868c1a74) | scheduling.node.test.mjs  | unit;seeded-differential-fuzz;30000-unit-cost-budget;Lean-scan-bridge;assertion-model-proof             |
| [`4de671a466`](https://github.com/smithersai/smithers/commit/4de671a4661888f368061d45e0c60e40a6e79390) | diagnostics.node.test.mjs | unit;seeded-fuzz;diagnostic-child-filesystem-e2e                                                        |
| [`ec3b157194`](https://github.com/smithersai/smithers/commit/ec3b1571946ac01b726da8edb7c692c74c262683) | diagnostics.node.test.mjs | unit;bounds;model-proof;Lean-bridge                                                                     |
| [`8856717c3a`](https://github.com/smithersai/smithers/commit/8856717c3a781e7cfe477427a4cca2131ef313e5) | diagnostics.node.test.mjs | unit;seeded-fuzz;model-proof;Lean-bridge                                                                |
| [`6397871dfd`](https://github.com/smithersai/smithers/commit/6397871dfde45ea95a988b270902fedd4966adb5) | output.node.test.mjs      | unit;seeded-byte-partition-fuzz;real-exit-1-child-stream-integration;frame-prerequisite-model-proof     |
| [`cfab4cd178`](https://github.com/smithersai/smithers/commit/cfab4cd178d3ac21092515ddb01cdb9dddfcc3f3) | output.node.test.mjs      | unit;seeded-byte-partition-fuzz;omitted-timing-and-private-callback-integration                         |
| [`612a0aaf6a`](https://github.com/smithersai/smithers/commit/612a0aaf6aa0413ce2703fe00f5bc4321305c901) | diagnostics.node.test.mjs | unit;seeded-fuzz;diagnostic-child-filesystem-e2e;model-proof;Lean-bridge                                |
| [`4aa9a859aa`](https://github.com/smithersai/smithers/commit/4aa9a859aab4e897922a00a4dde4fa4509c0f26d) | environment.node.test.mjs | unit;seeded-fuzz;real-executable-cwd-e2e;negative-control;anchoring-idempotence-model-proof;Lean-bridge |
| [`7e6e28e252`](https://github.com/smithersai/smithers/commit/7e6e28e252d04de39954cd426bdbe1641c72a892) | pathspec.node.test.mjs    | unit;seeded-fuzz;argv-child-filesystem-e2e;budget-model-proof;Lean-bridge                               |

| [`6068e5dd7c`](https://github.com/smithersai/smithers/commit/6068e5dd7cb48f8ff0e592e0efba3f9ae5a86a77) | markdown.node.test.mjs | unit, seeded fuzz, tutorial execution, normalization proof, Lean comparison |

## What the suites exercise

| Suite       | Production boundary / oracle                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| diagnostics | failure file/frame projection, same-pipe validation, bounded causes; 5000 paired positive/negative seeded cases; child/disk round trip             |
| scheduling  | heap batching vs independent scan oracle; 1200 workloads, 400 DAG/path/priority oracles; fail-closed native report decoder; 30,000-unit cost guard |
| pathspec    | 4000 UTF-8 byte partitions, exact argv budget, literal metacharacters; real argv subprocesses                                                      |
| economics   | changing-key action probes, actual persistence/reopen and symlink/hardlink refusal; 2000 budget cases                                              |
| benchmarks  | 3000 valid/invalid thousands groups; throughput/latency comparison; real child/log/baseline round trip                                             |
| transport   | 2000 native stream partitions; actual undici/HTTP response ownership across GC; cancellation/coalescing and drain                                  |
| output      | 500 UTF-8/CSI/secret partitions; actual exit-1 child pipes through folding and diagnostic projection                                               |
| environment | 2000 PATH vectors; real tool resolution after cwd changes; different-byte unanchored control                                                       |
| markdown    | 800 generated LF/CRLF pages checked against a file aggregation oracle, and a tutorial executed by Node                                             |
| bridge      | 1564 Lean-vs-production comparisons across nine semantic contracts                                                                                 |
| mutation    | eleven regressions applied only in child-loader memory; invalid same-pipe Lean model must fail kernel checking                                     |

Seed values and exact reproduction context are in each test. Assertions include
case indices. Randomness is deterministic. E2E labels above describe the exact
boundary exercised, not a complete `smthrs ci` invocation. File fixtures are
removed by their own `finally` blocks; no shared directory is cleaned.

`Contracts.lean` proves generalized path partition conservation, safe argv append,
action recovery modulo-nine periodicity/bounds/reset, budget exhaustion/bounds,
known-file/same-pipe frame prerequisites, timer bounds, assertion vocabulary
rejection, thousands grouping constraints, stream byte/chunk/truncation
properties, line-ending normalization and anchoring stability independent of later cwd. The runner audits theorem dependencies against the standard Lean logical axioms. It executes independent
path and scanning-bin models for bridge comparisons. The scan-bin algorithm has
**no heap correctness theorem**. Formal models do not prove TypeScript refinement,
Markdown recognition, regex equivalence, complete redaction, JavaScript GC/HTTP lifetime, Node/Bun type
compatibility, filesystem race freedom, floating point budgets, or OS path
resolution. Runtime tests supply bounded evidence at those boundaries.

The performance test is a coarse ten-second runaway guard for 30,000 scheduled
units. It checks correctness and emits elapsed time; it makes no speedup or
cross-host benchmark claim. Oversized individual pathspecs remain singleton
batches by production policy and can exceed the nominal argv budget.
