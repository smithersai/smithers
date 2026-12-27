Sequences drives the workshop's actual `ctx.client(profile, stack)` entry points offline. Save cases in the Sequences panel, run them, and open differences for the actual assertion. Nothing runs when a case is merely saved or imported. Browser, CLI and MCP share the same commands.

For a Smithers candidate whose approved ceiling is **2**, this contract checks four independent tasks with an explicit request for 64 workers:

```sh
node smithers-factory.mjs lab sequences '{"op":"save","name":"Explicit worker ceiling","profile":"default","steps":[{"id":"requested-workers","kind":"execute","key":"runner-budget","jobs":64,"tasks":[{"id":"api","deps":[],"value":1},{"id":"web","deps":[],"value":2},{"id":"worker","deps":[],"value":3},{"id":"docs","deps":[],"value":4}],"expect":{"peak":2,"hits":0,"values":{"api":1,"web":2,"worker":3,"docs":4}}}]}'
```

Use the returned `result.id` wherever `CASE_ID` appears below; IDs are allocated by Factory. Copy the exact Original revision from References and fixtures for `ORIGINAL_REVISION`.

```sh
node smithers-factory.mjs lab sequences '{"op":"run","id":"CASE_ID"}'
node smithers-factory.mjs lab sequences '{"op":"mutate","id":"CASE_ID","original":true}'
node smithers-factory.mjs lab sequences '{"op":"mutate","id":"CASE_ID","key":"ceiling","value":64}'
node smithers-factory.mjs lab sequences '{"op":"minimize","id":"CASE_ID","revision":"ORIGINAL_REVISION","trials":32}'
node smithers-factory.mjs lab sequences '{"op":"export","id":"CASE_ID"}'
```

A mutation uses a disposable harness. `caught` requires the current control to pass and the mutant to fail an actual assertion, reported with its step, field, expected and actual values. A green mutant, client error or timeout is `unproven`. `original:true` selects the pinned original implementation; setting mutations append one bounded setting to a copy of the current stack. These operations never edit source or the book.

An execute task returns its numeric `value` plus the sum of its direct dependency values. Dependencies must form an acyclic graph. Repeating a `key` within a sequence exercises warm caches; each sequence trial starts with a fresh harness. Optional expectations are `peak`, `hits`, and a complete `values` map. Do not expect a cold concurrency peak or zero hits on a repeated warm request.

TEVM uses `node tevm-factory.mjs lab sequences` with the same API. For an approved stride of **2**, record mining and rollback as follows:

```sh
node tevm-factory.mjs lab sequences '{"op":"save","name":"Mining rollback","profile":"effect","steps":[{"id":"network","kind":"rpc","method":"eth_chainId","expect":"0x7a69"},{"id":"checkpoint","kind":"rpc","method":"evm_snapshot","as":"beforeMine"},{"id":"mine","kind":"rpc","method":"evm_mine","expect":null},{"id":"height","kind":"rpc","method":"eth_blockNumber","expect":"0x2"},{"id":"rollback","kind":"rpc","method":"evm_revert","snapshot":"beforeMine","expect":true},{"id":"restored","kind":"rpc","method":"eth_blockNumber","expect":"0x0"}]}'
```

Only these five RPC methods are supported. Snapshot names bind actual returned IDs within that session; observations normalize IDs to those names so fresh sessions remain comparable. Network and block expectations use canonical lowercase hex quantities. Revert expects a boolean; mine accepts null, a boolean or a hex quantity.

For exactly two independent steps, `orders` runs A alone, B alone, A→B, B→A, and A→B→B→A. Each experiment has its own session; the last experiment retains one session through both orders. For example, save two TEVM reads (`eth_chainId` expecting `0x7a69`, `eth_blockNumber` expecting `0x0`) and run:

```sh
node tevm-factory.mjs lab sequences '{"op":"orders","id":"CASE_ID","revision":"ORIGINAL_REVISION"}'
node tevm-factory.mjs lab sequences '{"op":"orders","id":"CASE_ID"}'
```

`revision` selects the current base, the book's original revision, or a run key in the current book. Omit it for the current base. It never changes the book. Snapshot-dependent steps cannot be tested in reverse when their bindings would be missing.

Reference comparisons run each case on both its chosen profile and a pinned reference profile/stack. Pin the current or a historical stack, then supply the returned reference ID in `save.reference`. Smithers profiles: `default`, `serial`. TEVM profiles: `default`, `effect`.

```sh
node smithers-factory.mjs lab sequences '{"op":"pin","label":"Serial scheduling contract","profile":"serial"}'
node smithers-factory.mjs lab sequences '{"op":"review","id":"CASE_ID","signature":"FAILURE_SIGNATURE","reason":"Parallel execution intentionally overlaps independent tasks"}'
node smithers-factory.mjs lab sequences '{"op":"fork","id":"CASE_ID","reference":"NEW_REFERENCE_ID","name":"Updated reference contract"}'
node smithers-factory.mjs lab sequences '{"op":"policy","enabled":true}'
```

A case needs a reference or at least one explicit expectation. Assertions compare semantic JSON values; object key order does not matter. References compare every observed field. A maintainer may review an exact reference difference from the latest failing report on the current base. The signature binds the step, field, source, actual and expected values. Explicit expectation failures cannot be waived. Pinning a new reference and forking leaves the prior case, pin and reviewed exceptions intact; the fork starts without exceptions.

Minimization requires the same assertion failure in two fresh trials. It removes contiguous chunks, then individual steps, confirming each accepted reduction twice. It preserves the original and saves a separate minimized case and portable fixture. It returns the shortest sequence it found, its trial count, `exhausted`, `interrupted`, and `oneMinimal`. The latter means no single valid nonempty step deletion reproduced the chosen failure within the completed search. No global minimum or input-value minimization is claimed.

Export returns fixture JSON plus a download. Import with `{"op":"import","fixture":{...}}` or paste the exported text into the panel. Fixtures carry product, steps and an optional reference pin; supplied exceptions, reports and policy fields are rejected. Imported cases must be rerun and differences reviewed again. Pins from another generator revision require their original workshop; arbitrary compiler releases cannot be loaded here.

Approval replay is off initially. When a maintainer enables it, async `guard` replays every saved case on the candidate's actual stack before approval. Failed or incomplete checks block approval with remediation. Cases survive rule folds and rewrites. Agents can save cases, import expectation-only fixtures, run, test orders, minimize, mutate and export. Maintainers alone can pin/import references, fork baselines, review differences, change policy, or remove cases/references. Use `{"op":"remove","id":"CASE_ID"}` and `{"op":"unpin","reference":"REFERENCE_ID"}` to reclaim space. References still used by cases cannot be removed.

Limits: 24 cases, 8 immutable pins, 8 rolling reports, 32 steps per case, 64 tasks per execute, 64 KiB of steps, 256 KiB of total JSON state, 2–64 minimization trials, 4,096 client calls and 15 seconds per action/approval replay. Each awaited client call has a one-second timeout. Timeouts cannot forcibly interrupt synchronous code or cancel work inside a client without an abort API. Unknown fields, hostile keys, executable input, invalid graphs and out-of-range settings are rejected. Only allowlisted declarative operations are recorded; remove secrets from labels and identifiers before recording.

Run `node --test sequences.test.mjs`. Tests use executable scheduling/cache and RPC harnesses, including injected defects. Run the bundled client tests with `node --test ../workshop.test.mjs`. Multi tabs, arbitrary RPC endpoints, compiler processes and source-code fault injection are outside this harness interface.
