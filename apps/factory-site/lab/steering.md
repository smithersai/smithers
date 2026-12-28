# Steering

Choose a task and agent with **Hand off**. Select a recorded iteration, rule,
affected output and pending question. Explain the decision before confirming it.
**Pin beside live** compares recorded inputs, assignments, checks, file digests
and output; changing focus never changes the live run or the accepted book.

Queue routine messages and rule corrections. At the next step boundary, deliver
them once. **Verify correction** explicitly requests Factory’s
verification/review flow on the current base; it never approves a change.
**Stop now** blocks boundaries, practice, write checkpoints and human approval
until resumed. An urgent decision blocks those actions until explicitly resolved.

After delivery, group routine messages into a helper work packet. Its caller
returns a short summary, source and optional unresolved request. Closed helpers
retain unresolved requests. Requests are advisory; use **Interrupt** to install
an explicit decision gate. **Clear completed** reclaims resolved messages and
closed helpers whose requests were resolved.

Reconnect events are grouped into decisions, finished work and conflicts with
saved drafts. Duplicate events appear once; sequence gaps prevent acknowledgement.
Acknowledged sequences become a cursor, so old events stay dismissed. Drafts keep
their exact text until saved again or explicitly discarded.

**Teach me this repair** opens an isolated rules-JSON practice. An agent explains
numbered demonstration steps. **Pause / take over** invalidates its control token;
delayed or repeated commands fail. Edit only the highlighted rule, then **Test my
repair**. This calls `core.verify` without recording its candidate and independently
calls `core.recheck` with a different valid sibling setting. Both results must pass.
Some extreme rules have no distinct valid sibling fixture (for example 64 workers
under a ceiling of 64); practice refuses those cases without claiming success.

## CLI and MCP

The same commands work through `tevm-factory.mjs` and the shared MCP action API.
These Smithers examples use actual contract keys and need no run identifiers:

```sh
node smithers-factory.mjs lab steering '{"op":"handoff","agent":"Codex","task":"Repair runner concurrency budget"}'
node smithers-factory.mjs lab steering '{"op":"inspect"}'
node smithers-factory.mjs lab steering '{"op":"message","text":"Check explicit concurrency as well as the default."}'
node smithers-factory.mjs lab steering '{"op":"correct","key":"jobs","value":6,"reason":"Six independent tasks fit this runner; keep the existing ceiling."}'
node smithers-factory.mjs lab steering '{"op":"stop"}'
node smithers-factory.mjs lab steering '{"op":"resume"}'
node smithers-factory.mjs lab steering '{"op":"teach","key":"jobs","value":2,"reason":"Practice reducing the default worker budget."}'
node smithers-factory.mjs lab steering '{"op":"takeover"}'
node smithers-factory.mjs lab steering '{"op":"practice","draft":{"jobs":2,"ceiling":64}}'
```

`inspect.result` supplies the current epoch, live run, selected evidence, pending
messages, helper packets, practice token and catch-up groups. Use those returned
identifiers; do not invent run or message IDs. Remaining command fields:

| Operation | Fields besides `op` |
| --- | --- |
| `focus` | `run`, `rule`, `path`, `question`; optional `explanation`, `epoch` |
| `confirm` | `text` |
| `pin`, `boundary` | `run` (`boundary` optionally accepts `epoch`) |
| `compare`, `inspect`, `stop`, `resume`, `takeover`, `tidy` | None |
| `checkpoint` | Optional `epoch` |
| `urgent` | `text` |
| `propose` | Delivered correction `id` |
| `resolve`, `helperResolve` | `id`, `text` |
| `helperOpen` | `ids` array or JSON array string; optional `epoch` |
| `helperClose` | `id`, `result`, `source`, `request` (empty when resolved); optional `epoch` |
| `draft`, `discard` | `id`, plus `text` for `draft` |
| `events` | `events` array or JSON array string |
| `ack` | `through` sequence |
| `teachStep` | Current `token`, next `step`, complete rules `draft`, `explanation` |

Each event has exactly `id` (nonempty string), `seq` (positive integer), `kind`
(`decision`, `finished`, `conflict`), `text`, `run` (recorded key or empty), and
`draft` (local draft name or empty). Reusing an ID or sequence with different
content fails atomically. Keep sequences within 128 of the acknowledged cursor.

Agents may inspect, compare, queue routine messages, ingest events, demonstrate
practice, and process helper packets/boundaries. Agent focus, checkpoint, helper
and boundary commands require the current handoff `epoch`; demonstration uses
its own token. All other writes require `ctx.human === true`.

## Integration and limits

Completing a workflow step with `factory_report` delivers queued messages in
the same database transaction. A worker outside that workflow can explicitly
report a boundary. Refresh to see delivered messages after a disconnect.
A stop blocks the next proposal, approval or step report. External tools already
running still need to be stopped at their host. In the control room, press Escape
during agent practice to take over. Select a text field to use on-device dictation
where the browser supports it.

Helper packets do not spawn processes. Source descriptions and imported events
are caller reports, not independently verified execution evidence. Comparisons
use the supplied book; observed tool calls are unavailable and reported as null.
Practice repairs rules, not arbitrary source code, and never publishes or approves.

Limits: 64 messages, 16 helper packets, 16 drafts, 128 pending events, 32 messages
per helper, 256 KiB of JSON state. Full queues reject further additions; nothing
silently drops pending work. Discard drafts, acknowledge events or clear completed
items to reclaim space. Unknown fields, hostile object keys, non-JSON values,
unsafe numbers and malformed imports fail without mutating the input.

Run `node --test lab/steering.test.mjs workshop.test.mjs` in the Factory site directory.

Focus a question on a rule or generated path before answering. The workspace
returns `question.changed` when its inputs change. Review the old and new
values and save focus again. Without an explicit dependency the question
tracks the entire accepted revision. Reviewing a particular file uses its
recorded digests across profiles.
