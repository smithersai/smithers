# Application state models

Lean 4 models of the state Smithers keeps for people and agents: plan trees, chat, the shard sequencer, and the rules
that decide who may write. Every model is self contained: Lean core only, no `sorry`, no added axiom.

A theorem is about the model. What ties a model to the code that runs is in the last column.

| Model | States | Tied to the source by |
| --- | --- | --- |
| `PlanTree`, `Chat`, `Machine` | `@smthrs/app-state`: the reducers and the replay of a local queue | the `oracle` traces |
| `Sync` | `@smthrs/app-state`: a reference envelope. **No shard runs it.** | the `oracle` traces |
| `ShardServer` | `@smthrs/sync`: the sequencer `DoSqliteShard` runs, and its client | the `shard-oracle` traces |
| `RunLease` | `@smthrs/journal`: who owns a run, and recovery after a death | a reading |
| `OutboxHandoff` | `@smthrs/effect-tanstack-db`: retries, withdrawal and hand-off of a queued write | a reading |
| `EffectOnce` | the integrations and engine store: a provider's reply is recorded once | a reading |
| `DriverLease` | `apps/sh`: who drives a shared session | a reading |

**Traces.** The TypeScript suite generates seeded operations and runs them. The compiled model runs the same
operations. Both digest every answer and every state, and the digests must match. The model's side is saved as a
receipt, so the suites compare without Lean. A receipt carries a digest of the Lean sources it came from, and the
suite fails when they change without it.

**Readings.** `readings.json` names the TypeScript declarations a model was written from, with a digest of each. When
one changes, the check fails until someone has compared it with the model. Comments and layout don't count. A reading
says that the source hasn't moved, not that the model is right.

## Check

With the workspace installed and Lean 4.32.0 on the path:

```sh
node lean/smithers-state/check.mjs
```

It compares the readings, builds with warnings as errors, rejects any theorem that rests on more than Lean's three
standard axioms, runs both oracles, and compares their receipts. CI runs it through `pnpm run verify:lean`.

| You changed | Then |
| --- | --- |
| a model, an oracle or a trace generator | `node lean/smithers-state/check.mjs --write`, and review the receipt's diff |
| a source named in `readings.json` | compare it with its model, correct the model, then `node lean/smithers-state/check.mjs --reread` |

To compare the TypeScript with the saved receipts, without Lean:

```sh
(cd packages/smithers/app-state && pnpm exec vitest run test/DifferentialFuzz.test.ts --coverage.enabled=false)
(cd packages/smithers/flows/sync && pnpm exec vitest run test/ShardServer.lean-diff.test.ts --coverage.enabled=false)
```
