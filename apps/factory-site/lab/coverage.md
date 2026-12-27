Coverage reviews bind a ticket to a real candidate in the current book. Open a review, assign feature × architecture-layer cells, attach measured evidence, then record a maintainer decision. A relevant cell requires an owner and claim; a cell outside the change requires a reason. Updating a cell or adding evidence reopens approval.

Use the same operations in the browser, CLI or MCP. JSON fields accept objects or JSON strings, so the browser's JSON editors use the same validation. No dependencies or network are needed. The reviewer checks the policy during acceptance.

Start with actual candidates and input digests from **Pinned candidate inputs**. CLI examples below use shell variables populated from those real records, never invented run IDs or measurements:

```sh
node smithers-factory.mjs lab coverage '{"op":"inspect"}'
# Set RUN to the current candidate key printed by the workshop.
node smithers-factory.mjs lab coverage "{\"op\":\"open\",\"run\":\"$RUN\",\"ticket\":82,\"title\":\"Scheduler cache upgrade\",\"assumptions\":\"Persistent cache rollback must preserve join results\"}"
# Set REVIEW to the returned review identifier.
node smithers-factory.mjs lab coverage "{\"op\":\"cell\",\"review\":\"$REVIEW\",\"cell\":{\"id\":\"rollback-storage\",\"feature\":\"Cache rollback\",\"layer\":\"Persistence\",\"owner\":\"runtime-maintainer\",\"na\":\"\",\"claim\":{\"kind\":\"capacity\",\"workload\":\"100 isolated identities execute and roll back cached joins\",\"samples\":1000,\"users\":100,\"environment\":\"Node 22; packaged Linux runtime; clean cache\",\"metric\":\"cross-identity cache reads\",\"operator\":\"eq\",\"threshold\":0,\"inputs\":[\"0:src/scheduler.ts\"],\"dependencies\":[],\"artifacts\":[\"report\"]}}"
# Replace the input path above with the actual profile-prefixed path from the book.
# Record measured values in evidence.json, then submit it as an object:
node -e 'const fs=require("node:fs"); console.log(JSON.stringify({op:"evidence",review:process.argv[1],evidence:JSON.parse(fs.readFileSync("evidence.json","utf8"))}))' "$REVIEW" > evidence-command.json
node smithers-factory.mjs lab coverage "$(cat evidence-command.json)"
node smithers-factory.mjs lab coverage "{\"op\":\"decide\",\"review\":\"$REVIEW\",\"decision\":\"approved\",\"note\":\"Reviewed ticket, commits underneath, workload and retained reports\"}"
node smithers-factory.mjs lab coverage '{"op":"policy","required":true}'
```

`tevm-factory.mjs` accepts the same commands. Set the ticket to the candidate's linked issue when present. Shell variables must contain the identifiers returned by the application; avoid interpolating arbitrary text into JSON. Generate arbitrary text commands with `JSON.stringify` as in the evidence example.

An evidence record has these fields (replace every placeholder and `null` with actual results before submission):

```json
{"cell":"rollback-storage","tree":"<SHA256 output of the tree tested>","inputs":[{"path":"0:src/scheduler.ts","digest":"<SHA256 of that exact tested input>"}],"dependencies":[],"samples":null,"users":null,"observed":null,"status":"passed","diagnostic":"","artifacts":[{"kind":"report","ref":"artifacts/82/cache-isolation.json","uploaded":true,"redacted":true}]}
```

The attached claim snapshots the cell's workload, environment, metric and threshold: evidence explicitly reports testing that claim. Claim comparisons are `eq`, `lte`, or `gte`. Counts must be positive safe integers below one billion; observations and thresholds must be finite numbers. A one-user smoke result leaves a 100-user claim untested. The latest record for each cell controls readiness; previous failures stay in the history.

Declare all relevant input paths and dependency digests, including environment/toolchain/configuration pins when they affect validity. Paths are prefixed with the zero-based profile index to distinguish identical paths across generated variants. Evidence must contain exactly that input and dependency scope. Changed inputs report the first mismatch; absent tree pins produce unknown, with no live-checkout fallback. Unchanged scoped inputs can be reused across unrelated tree changes. A changed claim requires new evidence. Field and array order in claim snapshots is significant; keep it stable when reusing evidence.

For a downstream review, set claim `kind` to `consumer` and include `consumer`, `task`, and a nonempty `checks` array naming the consumer's own checks; require a `report` artifact. Run the upgrade in a clean consumer workspace yourself. Record failed downstream imports as failed evidence, even if factory checks passed. Failure records require a diagnostic and separately flag absent retained/redacted `transcript`, `timings`, and `flow` artifacts. Declare required artifacts before testing. Artifact kinds are `transcript`, `timings`, `flow`, and `report`; references remain visible in the evidence details.

Other commands:

- `{"op":"decide","review":"…","decision":"returned","note":"…"}` returns a conflict to implementation with retained evidence.
- `{"op":"rebase","review":"…","run":"…","assumptions":"…"}` binds a verified current-base candidate and its ancestor decisions, retains evidence, and reopens approval. Rerun changed inputs and review changed assumptions before deciding again.
- `{"op":"attest","review":"…","evidence":"…"}` lets a maintainer attest an agent or imported report.
- `{"op":"export"}` returns a JSON download. `{"op":"archive","review":"…"}` returns that review as a download and removes it from active state; save the download to retain the history.
- `{"op":"import","json":{…}}` replaces active reviews, keeps current policy, and resets all approvals and attestations. Only export-schema version 1 is accepted.
- `{"op":"policy","required":false}` disables the acceptance requirement.

Required reviews are opt-in. Once enabled, every active review for a candidate must be approved and current, with at least one applicable cell, sufficient evidence, declared artifacts, and passing core checks. The guard does not approve or publish anything. Agents can open reviews, assign cells, submit evidence and reopen reviews; only maintainers can decide, attest, change policy, import or archive. Agent evidence needs explicit maintainer attestation.

Bounds: 24 active reviews, 64 cells per review, 128 evidence records per review, 128 pins per scope, and 256 KiB total JSON state. Commands reject unknown fields, hostile keys, non-JSON data and invalid imported schemas. Archive before reaching capacity. No data is silently evicted.

Choose **Rebuild and attach profile checks** to measure the two local clients directly. The `measure` command takes a review ID. It verifies the pinned output on a fresh run. External checks require supplied evidence. Workloads, dependency pins, artifact retention and redaction are maintainer-attested reports, not independently verified storage receipts. Core candidate checks and tree digests come from the actual supplied book. Ancestor “commits” are accepted workshop decision keys, not repository commit history unavailable to this interface. Reviews cannot discover omitted interaction cells, missing dependency declarations or false reports. No changes are proposed or published.

Run validation: `node --test coverage.test.mjs`.
