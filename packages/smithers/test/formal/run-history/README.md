# Run-history regression evidence

Directly exercised historical revisions:

| Revision                                           | Exercised boundary                                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `900e6bbf20c15092e980fbc8e30bc6488d66be72` (#4438) | Bounded production history, UTF-8 paging, generation evidence, SQLite transport close/reopen |
| `549ae341f74e63cd98352a202709c09748d898c1`         | Immutable prefix replay, structural sharing, compiled ordering comparison                    |
| `c5f34c0eebc71f5694904071641b452b9a9a6065`         | Strict history reader count/byte boundaries                                                  |
| `674dfc6eecca2d22b14617ae2d35d1be1cd1081e`         | NUL identifier admission versus native SQLite length                                         |
| `7b125be79ef64038b49fea4e169066c3d2f935df`         | Identifier and sequence boundaries, exhaustive isolated-surrogate refusal                    |
| `6949bb624eb97803645893b5159e6cb78540875a`         | Conflicting event identities at one replay coordinate                                        |
| `85b36da1d425aa825bde5301fe947889196eb4cf`         | Empty/stalled continuation refusal                                                           |
| `4cf7ab0b46350f651554978c24d903afbfdaf0b6`         | Replay read cap charged before lineage filtering                                             |

These are boundary claims, not complete coverage of every change in these revisions. Diagnostic cases additionally relate to `a903d2ce81dfd790fd8a788a41970573838db6ab` and `4fe3f07241171aab2f7e1d2c3388250899c8b2d4`.

From `packages/smithers`, independently of Vitest:

```sh
node --experimental-strip-types test/formal/run-history/run-reference.mjs
```

The runner requires the existing `leanprover/lean4:v4.32.0` toolchain and checks both the checked-in pin and actual version. It kernel-checks sixteen theorems, audits each theorem's axioms (only Lean's standard `propext`, `Classical.choice`, `Quot.sound` are allowed), compiles the reference with dynamic linking in a fresh temporary directory, and removes that build afterward. No dependency installation is performed. Actual current proof dependencies are `propext` and `Quot.sound`.

The compiled executable is compared with production on 100 retention and 100 replay-order inputs and 40 stale/current generation observations plus 100 seeded 24-operation generation traces. Generation bridges restrict gaps to generations at least the current watermark; stale-gap and ancestry behavior remain outside this abstraction. The same Node entry runs 500 seeded JSON trees, queue compaction, UTF-16 field reconstruction including split surrogates, 20 rewind scenarios and a correctness-checked 32 MiB input workload. Without compiling the model, use `node --experimental-strip-types test/formal/run-history/check.mjs`; this explicitly omits compiled-reference comparisons. The root `//:verifyLean` target runs `.github/scripts/ci/verify-lean.sh`, then the workspace's recursive `verify:lean` script invokes this package's runner. The target uses installed workspace dependencies outside the sandbox and disables caching. Run the Smithers and time-travel package suites for the Vitest tests. The replay fault tests live in `flows/time-travel/test`.

`Retention.lean` proves encoded-natural-size queue bounds/suffix preservation, a single-execution generation watermark abstraction, immutable replay-list append order/count, and code-unit take/drop reconstruction. These proofs do not verify TypeScript, JSON/UTF-8 encoding, SQLite, admission schemas, transactions, ancestor tracking, concurrent recovery or allocation complexity. Finite production comparisons bridge the compiled retention, replay ordering and generation abstractions only.

`HistoryPersistence` closes/reopens a real SQLite file containing generated event envelopes, then streams paged rows through the production history reader. It checks exact results across page sizes, field retrieval, fixture-level run filtering and stale/current generation behavior. Its SQL transport fixture is not the canonical `SqlJournal` implementation. `HistoryReplayFaults` injects faulty Effect services solely for refusal paths; it makes no successful-storage claim. `HistoryJournalIdentity` demonstrates native SQLite aliasing/length counterexamples and exercises the actual production admission schemas.

Performance checks are local regression/hang guards with correctness assertions, not speedup claims or live-host benchmarks. `HistoryJournalRecovery` runs real journal migrations, randomized transaction aborts, retries and duplicate acknowledgments. It folds the committed payloads through the production projection at four page sizes. The additional model establishes retry equivalence, idempotent commits, fresh append order and uniqueness for lists of natural identity keys. Its atomic commit decision is an assumption. It does not model the SQL engine, concurrent writers, process crashes or a disk restart.
