# Dispatch

A durable, bounded queue for workshop changes. Browser, CLI and MCP use the same
`apply` commands. The reviewer checks the queue before accepting a proposal. It performs no host operations, publication, or network calls.

Queue a real Smithers contract change:

```sh
node smithers-factory.mjs lab dispatch '{"op":"enqueue","title":"Use eight workers","key":"jobs","value":8,"reason":"Allow independent tasks to overlap within the approved ceiling"}'
node smithers-factory.mjs lab dispatch '{"op":"start"}'
```

`enqueue` returns a generated job ID. `start` returns its ID, base and claim token.
Use the returned values, replacing the shell variables below:

```sh
node smithers-factory.mjs lab dispatch "{\"op\":\"checkpoint\",\"id\":\"$JOB_ID\",\"token\":\"$CLAIM_TOKEN\"}"
node smithers-factory.mjs lab dispatch "{\"op\":\"review\",\"id\":\"$JOB_ID\",\"decision\":\"approved\"}"
node smithers-factory.mjs lab dispatch "{\"op\":\"propose\",\"id\":\"$JOB_ID\"}"
node smithers-factory.mjs lab dispatch '{"op":"sync"}'
```

`checkpoint` invokes the real `ctx.core.verify`. `propose` rechecks cold and returns
an explicit proposal for Factory to verify, record and link to review.
It does not approve that proposal. `sync` finds actual book receipts and acceptance;
it never infers success from an interrupted request. If recording failed and no
receipt exists, a maintainer can confirm absence with `resolveProposal` and the job
ID. Check other branches before confirming absence. `issue` is optional on enqueue.
`tevm-factory.mjs lab dispatch` also works, with `chainId` or `stride` contract keys.

Pause from the toolbar or run:

```sh
node smithers-factory.mjs lab dispatch '{"op":"pause"}'
node smithers-factory.mjs lab dispatch '{"op":"release"}'
```

Pause parks queued jobs while active claims can finish. Failed checks or rejected
reviews also pause dispatch. Repair and accept the base through the workshop, then
release: this performs a fresh verification of the current settings, including core
workspace checks. Queued claims capture that repaired base when started. Release
creates no recorded proposal. At the core's 32-rule stack limit, fold rules before
this check. A changed base invalidates active claims' verification; recover them.

After workers have stopped, `recover` clears interrupted claims as a group without
rerunning completed verification, dismissing reviews, or retrying effects. Agents
may enqueue, start, checkpoint, inspect, sync and export. Recovery, replay, reviews,
pause/release, proposal creation, absence confirmations and all external-effect
writes require `ctx.human === true`. A stale token cannot checkpoint a recovered job.

Dependencies are earlier job IDs, or small expected-contract tests:

```sh
node smithers-factory.mjs lab dispatch "{\"op\":\"enqueue\",\"title\":\"Limit the release runner\",\"key\":\"ceiling\",\"value\":16,\"reason\":\"Keep release execution within runner capacity\",\"deps\":[{\"id\":\"$PROVIDER_ID\",\"key\":\"jobs\",\"value\":8}]}"
```

Provisional computation may use a verified provider before its review is accepted.
Promotion requires approved reviews and accepted provider proposals. Tests compare
verified provider settings, then current accepted settings after landing; changed
parameters block dependent jobs. Rejecting a provider marks all descendants stale,
retaining their reviews and effects. Recompute and review again on the latest base.
The guard protects enrolled proposals and matching verified outputs, including
folds; unrelated outputs have no global review gate. Identical outputs can therefore
require resolving more than one enrolled job's review.

Run `{"op":"plan"}` before `{"op":"replay","id":"…"}`. The plan marks verification,
review, proposal and external effect as reused, recomputed, blocked or externally
committed. Replay resets computation and review, preserving completed effects and
proposal receipts. An accepted proposal is never resubmitted by replay. Computation
uses the current base; this is checkpoint replay, not arbitrary source time travel.

Optional enqueue fields `effect` and `compensation` describe an external intent and
its supported remedy. Their workflow is deliberately explicit:

1. After checks and review, `authorizeEffect` records approval time and base.
2. `beginEffect` persists an uncertain outcome and returns the stable job ID as an
   idempotency key. Only then perform the external action yourself. No command here
   performs it. After a base change, renew approval before beginning another attempt.
3. `reconcileEffect` with `outcome:"receipt", receipt:"registry/releases/2026.12#etag-123"`
   records maintainer-supplied evidence. If inspection confirms no write happened,
   use `outcome:"absent"` to permit retry with the same key. Recovery never assumes
   absence. An uncertain result blocks retry, replay and promotion.
4. `compensate` records a separately performed remedy's receipt. It preserves the
   original receipt and does not pretend to undo remote state. Compensated work
   cannot promote as if its original external intent remained satisfied.

Effect commands take `id`; reconciliation and compensation receipts are bounded
text. Receipts are declarations, not independently authenticated remote evidence.
Approval, intent, original receipt and compensation receipt remain separate.

Limits: 64 jobs, eight earlier providers per job, 16 effect attempts, 256 KiB JSON
state. Unknown fields, hostile keys, non-JSON values, cycles, invalid integers and
malformed persisted state are rejected. Export uses `{"op":"export"}`; no import
command trusts saved check flags. Factory restores validated durable state.
Provider tests cover the workshop's numeric runtime contracts, not arbitrary API
signatures or executable user tests. No timers or background workers are included;
workers explicitly drive claims and checkpoints across invocations.

Verification: `node --test dispatch.test.mjs`. Tests use a core contract double and
exercise state, permissions, recovery, failure paths, provider checks and hostile
input. The workshop suite exercises the actual core with the generated profiles.

When a worker claims a job, Factory records the active rulings for the target
setting and declared provider settings. Default worker counts also depend on
the ceiling. The workspace returns `updates` containing the previous and new
rationales. Affected jobs must be replayed and reviewed against the replacement.
Other jobs can continue. Already committed effects keep their receipts.
