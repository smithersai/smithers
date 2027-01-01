# Optimistic replay

In `SmithersState/Machine.lean`, `rebasePending_preserves_wf` proves that replaying any finite queue from a well-formed plan preserves parent existence and acyclicity. `rebasePending_append` proves that stopping after any prefix and resuming with its state gives the same final state and ordered decisions as uninterrupted replay.

The TypeScript differential suite checks every split of each recorded replay in 500 seeded traces. It checks each prefix against single-command replay and an independent tree walk. A refused command must return the same state object. These checks run alongside the saved Lean oracle comparison without changing the trace inputs. A failing split reports the seed, operation number and prefix length.

# Receipt retention

In `SmithersState/Sync.lean`, `retry_after_history` proves that an accepted command keeps its original receipt through any finite sequence of submissions and epoch changes. Retrying with the current epoch returns the original first sequence and count and leaves the shard unchanged. This also covers an accepted command that emitted zero events, even if a later command used its first sequence.

`StateSpace.test.ts` checks the TypeScript reducer against a finite model with three keys, three commands for one message and at most one epoch change. It explores 323 histories and checks both epochs at each submission, including stale retries, conflicting payloads and zero-event receipts.

# Verification

From the repository root with workspace dependencies installed, run

```sh
(cd lean/smithers-state && lake build SmithersState.Sync)
(cd packages/smithers/app-state && pnpm exec vitest run test/DifferentialFuzz.test.ts test/StateSpace.test.ts --coverage.enabled=false)
```

Run `pnpm exec vitest run` in the package for the full coverage gate.
