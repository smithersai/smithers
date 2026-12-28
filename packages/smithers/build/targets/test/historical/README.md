# Historical target tests

Run `node packages/smithers/build/targets/test/historical/run.mjs` from a workspace with dependencies installed, Node 26 and Lean 4.32. The root Lean verification target invokes the same entry point. Generated Lean files live in temporary directories.

| Historical change                        | Production boundary and evidence                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 0d573143c8183f2e52ea441bded2c94f317ab933 | Real preload probes with a controlled clock distinguish an expired deadline during pipe drainage from a child still running.      |
| 010fdd2107198233c6431f4a04a0594560bfce61 | Shell declarations retain execution exclusivity. Metadata tests do not exercise concurrent scheduling.                            |
| da318f8be807956a98eadf0aecd6e86c3f36cec6 | Filesystem and glob cases check the identity of link text independently of referent contents.                                     |
| 7854837cacc2eeeb7c725ee77eb504069dec4903 | A local HTTP server exercises response limits, partial responses and body handling. These tests cover the response boundary only. |

The scheduler tests compare shard assignments and dependency closure with independent calculations. Deterministic large cases record timings for dense and sparse placement and graph analysis. The timings describe the current run and impose no cross-machine latency threshold.

Six theorems cover preservation of selected paths, inclusion and upload limits in Lean models. Generated examples check observed ownership, reachability, shortest distances, retained bytes and overflow transitions against production. The distance oracle expands the reached set synchronously. Its comparisons cover bounded graphs. The proofs do not establish general correctness of the JavaScript implementation or its operating-system interactions.

## Discovery and timeout checks

These cases need Git on PATH. All generated workspaces use temporary directories.

| Change                                   | Scope                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 53ac40ee757f8defb00075ea90c56025eba37c62 | Compare nested ignore decisions for 54 paths with Git's untracked file list. Exercise discovery, wildcard and explicit directory prefixes.                                                                                                                                                                                  |
| 5d901339dacde62264a2843d20161785678488f2 | Count actual directory listings in two walks over 12 parents with 8 children each. Each walk must list exactly 110 directories. A delayed wave of grandchildren exposes excess concurrency. Check matcher compilation counts at 1 and 257 candidates. Workspace manifest checks cover the resulting contract independently. |
| 1c6adeafd91d78edd8dd30de3256eef0c538a031 | Compare declared and overridden timeouts with the execution payloads from Build, Test, Run and Diff. Verify malformed and out-of-range rejection.                                                                                                                                                                           |
| df7b1a6b5ba64694d444b4ce908af0ab80dbe047 | Exercise the Shell declaration range at zero, the maximum and one unit above it. Other target flavors from the same revision are outside this check.                                                                                                                                                                        |

Discovery.lean models the final matching rule and ancestor exclusion. Its inputs represent rule decisions, so Git supplies an independent check of pattern semantics. For both walks the proof checks the recorded listing counts in batches, including the initial and final states. Timings include a gate and carry no throughput guarantee. Matcher counts use the installed Minimatch implementation.

Timeouts.lean concerns integer milliseconds and admission bounds. Generated examples compare the arithmetic with observed payloads and rejection at the edges. These checks stop at the execution plan. Actual process scheduling and termination are outside their scope.

## Commands run from nested directories

| Change                                   | Scope                                                                                                                                   |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| fef3186a73578979a22f691c448d0e4d3b1feb0c | ESLint must select both the rooted and local sources while retaining the original key inputs.                                           |
| 4b2a0eb97109f17e2827e8054d1106b007897231 | Check the workspace-rooted ESLint config separately from the sources. Biome and dprint have separate lowering paths outside this check. |
| 2967d057b55a30bb38762ac89224ac15ae597020 | A Shell.Test declaration for a Bash script selects Bash and preserves arguments, including the empty string.                            |

The CLI probes run the installed ESLint with the planned arguments and verify the exact file list, then introduce one violation. The POSIX probe substitutes the local file for the plan's script token and executes the selected interpreter. These probes do not run the entire build executor. Generated cases use directory components without dot segments. Commands.lean proves cancellation of parent steps and suffix selection on strings. The proof assumes normalized paths and does not model filesystem aliases or ESLint glob expansion.

## Digest operations

| Change                                   | Scope                                                                                                                                                |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 82dc668ffe4399e919863ee9655712fb5f635ace | Measure read capacity on 134 files from zero through two chunks. Compare each digest to the Node implementation.                                     |
| f4c221a8116ba3e13103a5db99067d72caaf67b8 | Check 512 repeated lookups on one index and retry after a failed open.                                                                               |
| d1031d9832e977b92c697b9f913392132d0325d7 | Ten overlapping batches use a settled index. Check each of 48 files and six parents once, then change a file and require a new invocation to see it. |

The tests count filesystem operations at the injected I/O boundary. They use a clock past the settle window for unchanged files. Costs.lean proves buffer and aggregate capacity bounds for positive chunk limits, plus elimination of known keys. Generated observations compare these rules with the real calls. The model assumes a stable input set during one invocation. Filesystem races and promise scheduling remain outside the proof. Read capacities do not measure process memory.

## Directory batches and suite data

| Change                                   | Scope                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 018c982b70cf3cf3e740f8c121275b45b988f46e | Observe the default confined directory reader on real files. Check reads, yields before each new buffer, close, and overflow at the smaller limit.                                    |
| d56d820f9ccc369d7af8c63466fdda4f84d68103 | Expand a Bun suite's workspace setup file, 16 helper fixtures and tsconfig. Mutate each separately and check that only its input digest changes. A nonmatching file must change none. |

The listing test temporarily instruments Node built-ins in a separate test process. It checks calls to setImmediate, without measuring wall-clock delay. Wide.lean proves a bound on read batches and specifies which manifest entry a single edit affects. The suite probe stops at digest material. It does not run Bun or check executor cache hits.

## Declaration guidance

For ff58cf0054e3fc97574bac1b9e649328e08fcd1c, the Filegroup test checks the public error text. Strict nested Effect schemas exercise ties, capitalization, unrelated keys and both listing limits. A full edit matrix on short ASCII keys supplies the eligible candidates. Guidance.lean proves that selection from this list returns a candidate of minimum cost and that pairwise ties favor the earlier key. The proof assumes the eligibility calculation. It does not model normalization or the schema parser.
