# Historical target tests

Run `node packages/smithers/build/targets/test/historical/run.mjs` from a workspace with dependencies installed, Node 26 and Lean 4.32. The root Lean verification target invokes the same entry point. Generated Lean files live in temporary directories.

| Historical change | Production boundary and evidence |
| --- | --- |
| 0d573143c8183f2e52ea441bded2c94f317ab933 | Real preload probes with a controlled clock distinguish an expired deadline during pipe drainage from a child still running. |
| 010fdd2107198233c6431f4a04a0594560bfce61 | Shell declarations retain execution exclusivity. Metadata tests do not exercise concurrent scheduling. |
| da318f8be807956a98eadf0aecd6e86c3f36cec6 | Filesystem and glob cases check the identity of link text independently of referent contents. |
| 7854837cacc2eeeb7c725ee77eb504069dec4903 | A local HTTP server exercises response limits, partial responses and body handling. These tests cover the response boundary only. |

The scheduler tests compare shard assignments and dependency closure with independent calculations. Deterministic large cases record timings for dense and sparse placement and graph analysis. The timings describe the current run and impose no cross-machine latency threshold.

Six theorems cover preservation of selected paths, inclusion and upload limits in Lean models. Generated examples check observed ownership, reachability, shortest distances, retained bytes and overflow transitions against production. The distance oracle expands the reached set synchronously. Its comparisons cover bounded graphs. The proofs do not establish general correctness of the JavaScript implementation or its operating-system interactions.
