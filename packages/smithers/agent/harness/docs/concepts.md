---
title: "Concepts"
description: "The mental models behind @smthrs/harness: cells, the persistent realm, durable flow calls as the only I/O, and the design decisions each module enforces."
---

This page states the designs `@smthrs/harness` is built on: what each one
decides, and which module holds you to the decision. Three mental models
organize all of them: the cell, the persistent realm, and the durable flow
call.

## The cell loop

The SDK and terminal use the `code` profile by default. The model sees the
task, user corrections and one recent cell with its printed output or error.
Bindings live in the realm. Durable records, variable listings and call
summaries stay out of the prompt. The optional workspace profile adds
accounting and supervision. The low-level `CellTurn.teach` API retains its
workspace default for existing hosts.

When a host provides `read`, `edit` and `bash` to Qwen3.5-9B in Code Mode,
the prompt can retain several recent cells. Before keeping older cells, the
SDK counts the newest cell and its result against a 4,096 estimated token
budget. If they no longer fit together, the new cell starts a fresh page.
The latest result and user corrections always stay visible, even if they
alone exceed that budget. Starting a page leaves bindings and durable flow
results intact.

A run of the built-in agent is a sequence of frames. One frame is:

```text
model -> generated cell -> realm evaluation -> individually durable flow calls -> next transition
```

The model's whole answer is text, and the harness recovers a program from it:
every fenced `cell` block of the reply, joined in order into one JavaScript
program. That program is the cell. It runs inside a realm the run keeps, and
it states how the run should proceed by calling: `ctx.done(output)` completes
the run, `ctx.park(reason, message)` waits durably, and a cell that calls
neither continues to the next frame. `Sandbox.replTransition` builds the
`Cell.Transition` the journal records from that call.

The loop is cell-first rather than tool-call-first. The controller seals every
model request with `tools: []` and `toolChoice: "none"`, so continuation never
comes from provider plumbing: it comes from the transition the cell settled
and the budgets the run declared. A model that wants to read a file, run a
command, or ask a human writes JavaScript that awaits `ctx.call`, the same two
lines for every capability, and the harness turns each call into its own
durable boundary.

Four actors share the frame, and the package draws a hard line between them.
The model authors cells. The realm evaluates them. The controller (`CellTurn`)
decides what the transition means and what the next frame shows. The engine
(`EngineLike`) owns everything durable: sealed model steps, flow-call
settlements, journaled records, workspace measurement, checkpoints, and
suspension. The package is the translation between the four; scheduling,
persistence, transport, and model execution stay behind the ports.

A frame lookup writes an empty attempt marker when no terminal record exists.
Evaluation then runs outside the record activity, and its result is written
to the next slot. Replay skips existing empty markers before reconstructing
the terminal frame. An attempt that parks or is interrupted leaves a marker
and can resume its calls without an enclosing frame activity.

Call settlement uses the same attempt-marker protocol. The harness reads a
saved settlement before dispatch, including a per-call timeout, so reconstructing
a cell does not repeat a call whose settlement already exists. Unsettled calls
remain outside record activities so durable waits and permission parks can resume.
A known permission or guarded-timeout park records permission to retry; a native
durable wait does so when the host certifies it through `EngineLike.isSuspended`.
The host still admits the next attempt. An attempt marker with neither a settlement
nor permission to retry requires `EngineLike.recoverCall`; without it recovery
fails closed. That port enters the host's keyed durable activity, replaying an
existing result and leaving unfinished work to the engine's ownership and recovery
consent checks. `FlowEngineLike` uses the same activity for fresh and recovered
calls, including calls interrupted by a guarded frame timeout. A recorded native
timeout replays rather than dispatching again. Existing recorded settlements,
including legacy slot-zero settlements, remain readable. Call identities and
recorded trace facts do not change.

Compaction refuses empty or whitespace-only summaries before replacing transcript
content. Frame component timing includes failed and interrupted work, recorded
before realm teardown. Long check labels carry the full canonical input's digest
so truncation cannot merge their outcomes or invent a previous outcome.

A whole-frame timeout records the last dispatched and last delivered bridge
ordinals with the frame outcome. Replay reads that record before evaluating
the cell, reconstructs the settled prefix, and interrupts the bridge at the
recorded cutoff. Calls and checkpoints beyond that cutoff cannot run, and
JavaScript awaiting the interrupted bridge receives the same teardown as the
original attempt. Settled calls in this prefix use their recorded results,
including per-call timeouts. A limit rejection without a recorded frontier
still decodes for inspection, but replay fails with `incompatible_journal`
before evaluating it. A binding must return the frontier to resume such a
frame safely.

## Repl realm

A run holds **one** realm for its whole life. The realm is the run's memory:
names bound by frame 3 are still bound in frame 9, so a cell reads what earlier
cells built instead of re-deriving it, and nothing is filed on the way out. What
the next model turn reads is what the frame printed.

Consequences the code enforces:

- `Sandbox.Realm` is acquired once and scoped to the run, not to a frame.
  `QuickJSSandbox.openRealm` is the only implementation that offers one.
- The per-frame budgets (`steps`, `timeMs`, `totalMs`) reset at each frame; the
  memory budget cannot, so `memoryBytes` is a **run** budget enforced by the
  panel probe at each frame's close.
- The realm is sealed per frame, not per run: `ctx.done` / `ctx.park` latch for
  the frame they were called in and the host clears the latch as the next frame
  opens.
- `VariablesPanel` exists because the value is still there under the name the
  panel prints. The panel measures each name cheaply rather than serializing it.

Enforced by `Sandbox`, `QuickJSSandbox`, and `VariablesPanel`.

## Durable cell loop

A frame is `model -> cell -> realm evaluation -> durable flow calls ->
transition`. Every `ctx.call` is its own keyed, journaled, permission-gated
boundary. On a compatible journal, a crash or a permission park mid-cell
re-executes source from the top and replays settled calls. This requires the
same controller format, declarations, and deterministic cell computation;
changing key material can turn a replay into a fresh call.

Harness journal format 2 changes summaries to user context. The agent session
checks persisted trace versions before opening model or cell boundaries, and
`CellTurn.run` rejects controller state decoded from an older format with typed
`HarnessError` code `incompatible_journal`. Start a new run for old journals;
rc.0 has no compatibility promise. The session trace is best-effort telemetry;
the engine's sealed steps and recorded boundaries provide durable replay.

The controller's own reads of the world go through `EngineLike.record` for the
same reason. `(name, identity)` together key a record, and the controller folds
each boundary's purpose into its identity so it is correct even under an engine
that keys on identity alone.

Enforced by `CellTurn`, `Cell`, and `EngineLike`.

## Agent cell context

What a cell can see and reach, and nothing else:

- `ctx.call(flowName, input)` is the only authority. There is no `ctx.fs`, no
  `ctx.shell`, no `ctx.mcp`, no `ctx.spawn`.
- `ctx.flows` is the catalog, projected from the registry through
  `Cell.FlowProjection`, so the shape a cell reads is the shape the schema
  declares.
- `ctx.done`, `ctx.park` and `ctx.justify` are how a cell states its intent.
- `ctx.checkpoint()` mints a read-only view of the tree; a mint settles on the
  call channel and spends the call budget.

Enforced by the `QuickJSSandbox` realm prelude and the `Cell` contract.

## Flow registry

A cell may call only what the registry disclosed to it, and it must call the
declaration it was shown. `Cell.declarationDigest` is `@smthrs/registry`'s
`Descriptor.declarationDigest`, the one declaration identity for
`FlowDescriptor`; it hashes the complete material declaration, `Cell.CallIdentity` folds that digest into every call's identity,
and `CellCalls.make` re-derives it at the boundary: an entry that moved between
the frame that showed the catalog and the boundary that runs the call is refused
with `declaration_changed` rather than dispatched to a body the model never saw.

An executable binding answers before a discovered implementation, because a
binding is the implementation of the declaration it projected.

Enforced by `CellCalls`, `FlowBinding`, and `Cell`.

## Context window

The context assembled for one model request is immutable, provider-neutral, and
zoned, so a provider's prefix cache covers the stable span. Segments carry their
own digest and estimated token count, computed once at construction; the arrays
are frozen so a mutation cannot invalidate a cached digest silently.

The volatile block, the frame's state section, is a user message after the
transcript rather than inside the system context, so the whole stable span is
byte-identical for the life of a run. Each frame's section stays in the window
once written, and a later section lists only the calls settled since the last
one, so every request is the previous request, its reply, and new messages.
The newest section is read just before the frame's asks, or last when there
are none.

Compaction summaries are rendered as user messages, including summaries read
from older journal records. This keeps every compacted request anchored by a
leading user turn on providers that reject assistant-first conversations.
The settlement records the retained suffix's message count and the summary
used to replace its prefix. Applying that summary to the same window rebuilds
the next model context.

Enforced by `ContextWindow`, `Tokens`, and `Compaction`.

## Structured output

A boundary that must produce a typed value decodes the original `ctx.done`
value against the declared schema. String answers can use JSON text extraction
when the schema requires another type. Older text-only completions retain text
decoding. The boundary spends a bounded number of correction re-prompts,
and then fails with a typed, coded failure rather than prose. The failure names
the schema digest, the candidate digest, the corrections spent, the budget, and
a bounded list of `{ path, message }` issues, so two identical-looking refusals
are distinguishable and a consumer branches on `code`.

Enforced by `StructuredOutput`.

## Notification queue

Human steering reaches a run only at safe turn boundaries. The durable queue
decides which notifications a boundary may deliver; the harness folds what it
promoted into inserts and seat changes, journals the drain as a record so a
resumed run does not drain an already-drained queue, and never lets an
un-actionable steer look delivered.

Steering is considered after raised and rejected cells as well as successful
transitions. A completion is an idle boundary: queued follow-ups can keep the
run going. When the frame budget is exhausted, undeliverable notifications stay
pending in the durable queue for the host to carry forward.

A parked question remains answerable on the final frame. Its drain reads queued
answers on resume; an accepted answer grants one frame to process it when the
original frame budget is exhausted. Replay restores that delivery and extension.

A person's message or an outside change pending after the model returns holds
the proposed cell until another model frame consumes it. That frame opens with
a note that the cell did not run, then the delivered messages. On the final
frame the hold grants one frame, as an answered park does, including when the
proposed cell would have parked. If the drain finds nothing left to deliver,
the proposed cell can execute. A seat or thinking change alone holds nothing:
it applies after the turn closes.

An outside change that arrives while a cell runs refuses the cell's later
calls. A person's message that arrives then waits for the cell to close.

Enforced by `Notifications` and `Steering`.

Drains record personal instructions separately from delivered messages. System
events and outside-change facts reach the transcript without changing the task
used by completion and supervision. Replayed drains preserve that distinction;
legacy drains without an instruction list retain their original interpretation.

Interruption emits one `Aborted` event throughout the run, including realm setup,
catalog refresh and relevance readings. An active frame also closes as aborted
and retains its interrupted model-call receipt. A durable park is not an abort,
even when the engine parks by interrupting the run: when `EngineLike.isSuspended`
reports the park, the run emits no `Aborted`, and a frame parked inside a call
closes with outcome `suspended`.

A host's notes ride a drain beside the person's inserts (`Drain.notes`): the
model reads them after the supervisor's messages and before the person's, and
they never count as a person's instruction, never mark a frame as the person's,
and never answer a park. `Steering.withTimeLeft(source, { startedAt, budgetMs })`
notes the time a run has left at each boundary it continues through, such as
"Time left: 12 of your 40 minutes.", and in its last minute tells it to finish.
The clock is read inside the recorded drain, so a replay tells the same time.

An outside-change note names changed files as untrusted data. Re-read those files
before editing or writing; after a `stale_read` refusal, read again before retrying.
Outside-change delivery stays disabled until authenticated watcher ingestion,
durable delivery to the pinned coding run, and machine stale-write enforcement
are available.

Reserved `outside_change` payloads fail queue admission with
`NotificationError.code = "notification_refused"`. They never enter the journal;
other steers at the same boundary still deliver and replay.

## Step keys and the model layer

A sealed model step is keyed on the exact wire request plus the declared key
material. Anything that says _how long the caller will wait_ rather than _what
the model was asked_ is deliberately not key material: a step keyed on a budget
would miss its cache the moment a host retuned it. `SealedModelStep.modelCallMs`
is the example, and it travels on the step so the number the controller journals
as armed is the number the engine enforces.

Enforced by `EngineLike`, with the request shape owned by [`@smthrs/model`](/api/model).

## Child plans and the splice boundary

`Plan.Batch` describes children in source order; `EngineLike.splice` is the one
boundary that turns a batch into running children and streams their progress
back. The harness translates and never schedules.

Enforced by `Plan` and `EngineLike`.

## Model authoring surface

The cell contract is the text the model is taught with, and its size is a cost
the run pays every frame. The package pins a token ceiling on the rendered
contract, so growing it is a deliberate act with a number attached.

The contract has two profiles. `workspace`, the default, teaches a run that
changes a checkout: the REPL, rules 1 to 9, a worked bug fix and the
checkout's history fact. `conversation` teaches a run that answers a person
through the flows its catalog lists, such as a chat agent: the same REPL and
rules 1 to 6, byte for byte, without the example, rules 7 to 9 or the history
fact, whose `grep`, `read` and `edit` calls and tree evidence it has no use for.
Both texts are pinned to the byte.

The `jev` teaching is a section of its own, rendered between the environment
facts and the catalog only when the catalog binds `jev`. It carries the
thresholds a cell acts on (a boolean at probability 0.8, a choice or score at
the provider's confidence 0.7) and one worked example that the package runs
verbatim. It is constant for a run, so the cached prefix holds.

Enforced by `CellTurn.teach`, which renders the contract and the callable-flow
catalog into the prefix zone of a `ContextWindow`, where every transition
preserves them.

## Truncated writes

The call boundary refuses input fields byte-identical to known truncated output
when a flow declares writes or its input carries a command or script. Shell
programs can write without a declared write set, so their payloads are checked
conservatively. Ordinary non-writing search inputs can still consume fragments.
