# Suggestion intake

Open **Suggest behavior** from Issues. Importing a suggestion creates a
local, untrusted public request, without running a worker or creating an issue.
The same `apply` API serves browser, CLI and MCP. The reviewer enforces protection during approval.

Download a portable suggestion from the author form, or author through the CLI:

```sh
node smithers-factory.mjs lab intake '{"op":"author","reporter":"casey","origin":"https://github.com/acme/runner/discussions/42","title":"Eight tasks on an eight-slot runner","key":"jobs","value":8,"observed":"execute(nodes, root) peaks at four tasks. This runner has eight slots; expected peak is eight."}'
```

Save the returned `download.text` as `suggestion.json`. The document contains
`schema: "smithers/intake/1"`, the current product and pinned revision, reporter,
HTTPS origin, title and an example (`key`, integer `value`, `observed`). Origins
are attribution text and are never fetched. To import a saved file without unsafe
shell interpolation:

```sh
node smithers-factory.mjs lab intake "$(node --input-type=module -e 'import {readFileSync} from "node:fs"; process.stdout.write(JSON.stringify({op:"import",json:readFileSync("suggestion.json","utf8")}))')"
node smithers-factory.mjs lab intake '{"op":"inspect"}'
```

Use the actual request ID and source digest returned by import:

```sh
node smithers-factory.mjs lab intake '{"op":"preview","id":"<request ID>"}'
node smithers-factory.mjs lab intake '{"op":"confirm","id":"<request ID>","source":"<source digest>","note":"The proposed worker count matches the observed case."}'
node smithers-factory.mjs lab intake '{"op":"promote","id":"<request ID>","reason":"Use the measured eight-slot runner budget","issue":42}'
```

Preview calls `core.preview` and `core.verify` on the current base. It displays
actual before/proposed comparisons for both profiles, and saves measured evidence
without recording a candidate in the book. Reporter text is retained as evidence;
it is never executed as code or claimed to be an executable reproduction test.
Confirmation is an **unverified identity claim**, bound to that preview. It
cannot approve a candidate. Promotion requires a maintainer and a fresh, passing
preview. It snapshots the cases, origins and measurements into a fixture, returns
an attributed proposal for Factory to verify and record, and still needs
human review. `issue` links an existing issue; this module creates none.

Exact file duplicates are idempotent. Different reporters of the same normalized
example share a request. `fold` takes `id`, `into` and `reason`; it combines only
requests for the same rule/value and preserves original cases, source files,
confirmations, decision history and existing fixture snapshots. New attribution
or a fold invalidates the target preview. `reject` takes `id` and `reason` and
retains the evidence. `export` takes a `source` digest and downloads its original
normalized portable document. Declined/folded requests cannot run workers.

An empty observation is a valid incomplete report. Before enabling local response
drafts, run both deterministic response-policy checks:

```sh
node smithers-factory.mjs lab intake '{"op":"testPolicy","scenario":"incomplete"}'
node smithers-factory.mjs lab intake '{"op":"testPolicy","scenario":"unavailable"}'
node smithers-factory.mjs lab intake '{"op":"policy","protect":true,"autoReplies":true,"retries":2}'
node smithers-factory.mjs lab intake '{"op":"process","id":"<request ID>"}'
```

These checks test response routing; they do not claim a runner was contacted.
`process` prepares one local question for the first reporter of an incomplete
request, once. Import a completed example and have a maintainer fold it into the
original request to answer that question. A complete request instead calls the
verifier once. Exceptions consume the retry budget (0–3 retries after the initial
attempt), never ask the reporter for evidence, and finally mark an internal
escalation. Explicit preview consumes the same budget. Exhaustion stops further
runs on that request/base; a new base permits another bounded attempt. Failed
contract comparisons remain visible and cannot promote. No scheduler, messaging
transport or automatic publication is included; triage advances explicitly.

With `protect: true`, guard blocks any candidate whose effective settings break
an unreplaced fixture, including folded/rewritten rules. To change protected
behavior, preview and promote the replacement interaction first, then call
`replace` with `from`, `to` (fixture IDs) and a nonempty `reason`. Both fixtures
must concern the same rule. Replacement chains must be acyclic; old evidence is
retained. Protection defaults off and can be changed only by a maintainer.

MCP agents may author, import, inspect, export and make reporter statements.
They cannot preview, triage, promote, decline, fold, replace or configure policy.
State is limited to 256 KiB UTF-8, 64 records per top-level collection, 16
confirmations and 32 decisions per request. Files are limited to 16 KiB; text and
rule integers have additional limits. Full capacity fails atomically. Save
`inspect` output to archive all decisions/evidence before starting a fresh
workshop. The `tevm-factory.mjs` alias uses the same commands and its own contract.

Run `node --test intake.test.mjs`. Tests exercise orchestration with a contract-
shaped core double, malicious inputs, permission checks, folding, protection,
retry routing, state limits and escaped HTML. The integration suite runs in the
parent folder with `node --test workshop.test.mjs`.
