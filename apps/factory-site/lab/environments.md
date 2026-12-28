# Environments

Save a workshop’s pinned inputs and decision log, restore isolated drafts, and rerun actual workshop checks. Browser forms, CLI JSON, and MCP use the same `apply` API. The local runner saves versioned changes and links verified proposals to review.

Choose an environment by purpose and declared availability. Refresh and select it again after ten minutes, after a refresh, or after the accepted base changes. Each restored draft retains its destination. Availability is a human declaration, not a probe.

Save the current decision log or select a recorded failure. Choose **Candidate** for a failing `after` result or **Source** for a failing `before` result. Restore the same snapshot twice to investigate independently. Editing replaces that draft’s candidate intent; it never changes another draft, the snapshot, or the main book. Rerun before requesting review. A source failure can reproduce while its corrective candidate passes; results report these separately.

Terminate an attachment to retain the experiment without permitting further execution. Select a fresh replacement and attach the draft again. These are local records: no worker is started, stopped, contacted, or authenticated. Authorize any real worker separately; keep its credentials outside this app.

## CLI

Run from the integrated workshop. Use returned identifiers rather than inventing them. The UUIDs below illustrate identifiers from an earlier `inspect`; replace them with your own. For Tevm, use `tevm-factory.mjs` instead.

```sh
node smithers-factory.mjs lab environments '{"op":"register","name":"Maintenance runner","purpose":"maintenance","status":"available"}'
node smithers-factory.mjs lab environments '{"op":"inspect"}'
node smithers-factory.mjs lab environments '{"op":"select","environment":"5f44847e-f846-4c8a-80f6-95c9c3769737"}'
node smithers-factory.mjs lab environments '{"op":"capture","name":"Before scheduler maintenance"}'
node smithers-factory.mjs lab environments '{"op":"restore","snapshot":"196c27c5-7f8e-441c-8309-e6342b4d45f8","name":"Worker budget investigation"}'
node smithers-factory.mjs lab environments '{"op":"edit","draft":"bf4d910e-eaf2-475c-a4b3-8a117858bca2","key":"jobs","value":6,"reason":"Limit independent work to six tasks"}'
node smithers-factory.mjs lab environments '{"op":"rerun","draft":"bf4d910e-eaf2-475c-a4b3-8a117858bca2"}'
node smithers-factory.mjs lab environments '{"op":"propose","draft":"bf4d910e-eaf2-475c-a4b3-8a117858bca2"}'
```

To capture a failure, add `"run":"<actual 64-character run key>"` and `"phase":"before"` or `"phase":"after"` to `capture`. Omitting `phase` selects `after`. Select actual recorded keys through the browser or Factory’s book inspector. Each draft displays its own fixed-format CLI reproduction command; no imported shell commands are executed.

Other JSON operations:

| Operation | Fields after `op` |
| --- | --- |
| `refresh` | `environment`, `status`: `available`, `busy`, or `offline` |
| `export` | `snapshot`; returns manifest JSON and a download |
| `import` | `json`: the exported manifest as a JSON **string** |
| `terminate`, `attach`, `removeDraft` | `draft` |
| `removeSnapshot` | `snapshot`; remove referencing drafts first |
| `removeEnvironment` | `environment`; remove referencing drafts first |

`purpose` is `maintenance`, `review`, or `reproduction`. Names allow 1–80 characters; reasons allow 1–240. Rule values accept positive integers or canonical decimal strings within the current product contract. Unknown fields, hostile object keys, malformed references, and oversized data fail without changing state.

## Portability and boundaries

Export transfers a versioned manifest with the generator revision, accepted recipe, SHA-256 pins of every source string supplied by `core.files`, and optional failure intent/key/output/side. Pins use `ctx.hash(sourceText)` (JSON encoding), not raw-file hashing. Package/toolchain/lock descriptors are covered when present in those supplied sources. Raw source bytes, host paths, arbitrary commands, environment variables, worker configuration, and credentials are not collected. Do not put secrets in names or decision reasons; obvious credential assignments are rejected, but text inspection is not a general secret detector.

A new machine needs the matching offline workshop, clients, runtime, and dependencies already available. The manifest does not install packages, provision compute, or archive an operating system. Import validates structure and integrity, but its digest is not a signature or proof of successful execution. Restore replays accepted decisions, compares source pins, and re-verifies any claimed failure against its pinned key/output and failure side. Edits and reruns also replay; every candidate rerun calls `core.verify`. A baseline-only snapshot replays its accepted recipe; an empty baseline returns `{"checked":false,"decisions":0}` and stays “Not checked” until a draft change supplies a candidate. Historical failure bases are supported when still present in the accepted decision log.

Rerun summaries retain actual pass/reproduction status and output identifiers, not full logs. A passing draft change on the current base can produce a review proposal only through an explicit human `propose`; Factory must verify and record it. No acceptance or publication occurs here. MCP agents may inspect, capture, export, edit an attached draft, and rerun. Environment management, imports, restores, attachment lifecycle, deletions, and proposals require `ctx.human === true`.

State is capped at 256 KiB, 12 environment records, 16 snapshots, and 12 drafts, with bounded nested inputs. Export and remove older items before those limits. There is no domain-wide approval policy or `guard` export.

## Validation

```sh
node --test environments.test.mjs
```

Tests cover replay/verification boundaries, historical and accepted inputs, both failure sides, independent drafts, replacement attachments, stale selections, action permissions, source/history tampering, hostile JSON, limits, and escaped accessible forms. They use a deterministic core contract double. Run the integrated checks with `node --test ../workshop.test.mjs`.
