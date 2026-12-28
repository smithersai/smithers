# Local workflow catalog

Empty by default. Add packages or import an exported catalog. Everything remains offline. Browser forms, CLI JSON and MCP call the same `apply` function; only `run` returns `proposal.steps` for Factory's real verification and review. No publication, shell execution, or automatic approval occurs here.

Use the browser's **Add or import** forms or these CLI commands. These are configuration examples, not claims of an investigation or successful execution:

```sh
node smithers-factory.mjs lab catalog '{"op":"component","json":{"scope":"shared","name":"observe-scheduler","revision":"1","owner":"runtime-maintainers","steps":[{"action":"inspect","agent":"Codex"},{"action":"reproduce","agent":"Codex"}]}}'
node smithers-factory.mjs lab catalog '{"op":"workflow","json":{"scope":"repository","name":"scheduler-investigation","revision":"1","owner":"runtime-maintainers","interface":{"key":"jobs","min":1,"max":64,"default":4},"permissions":["human","agent"],"components":[{"scope":"shared","name":"observe-scheduler","revision":"1"}],"steps":[{"action":"test","agent":"Claude Code"}],"tests":[{"input":2,"expected":{"key":"jobs","value":2,"steps":[{"action":"inspect","agent":"Codex"},{"action":"reproduce","agent":"Codex"},{"action":"test","agent":"Claude Code"}]}}]}}'
node smithers-factory.mjs lab catalog '{"op":"resolve","name":"scheduler-investigation"}'
node smithers-factory.mjs lab catalog '{"op":"test","name":"scheduler-investigation"}'
node smithers-factory.mjs lab catalog '{"op":"run","name":"scheduler-investigation","value":2,"reason":"Investigate worker serialization with two workers","issue":58}'
node smithers-factory.mjs lab catalog '{"op":"export"}'
```

`tevm-factory.mjs` uses the same commands; select `chainId` or `stride` instead. For imports, pass the full exported object as `json` with `op: "import"`. JSON fields accept objects/arrays or their JSON strings, matching browser text areas. Integer command fields accept numbers or canonical decimal strings.

Resolution is **repository → system → shared**, then most recently added revision within that scope. Revisions are immutable labels, not sorted semantic versions. Resolution shows scope, owner, revision, shadowed alternatives and the full package. MCP resolves identically; a human-only winner never silently falls back to an agent-enabled alternative.

```sh
node smithers-factory.mjs lab catalog '{"op":"override","name":"scheduler-investigation","scope":"shared","revision":"1"}'
node smithers-factory.mjs lab catalog '{"op":"unpin","name":"scheduler-investigation"}'
node smithers-factory.mjs lab catalog '{"op":"impact","scope":"shared","name":"observe-scheduler"}'
node smithers-factory.mjs lab catalog '{"op":"upgrade","scope":"shared","name":"observe-scheduler","from":"1","to":"2","revision":"2","workflows":[{"scope":"repository","name":"scheduler-investigation","revision":"1"}]}'
```

The override example requires an existing shared workflow revision; upgrade requires component revision `2`. Impact lists **every dependent workflow revision**, including shadowed revisions. Upgrade creates new revisions only for the listed workflows. Other workflows retain their old component pins. Explicit workflow overrides remain pinned until changed or removed.

If component assignments change, upgrade rejects stale fixture expectations. Include a reviewed `tests` array on each selected workflow reference, using the same fixture format as the package. Expectations are never generated from the implementation. Components expand in listed order, followed by the workflow's own steps; the total must be 1–32. Fixtures check this normalized `{key,value,steps}` plan, not repository execution. A run requires passing fixtures, permission, valid product bounds and a successful core preview; actual verification is Factory's responsibility.

Actions: `inspect`, `search`, `reproduce`, `edit`, `test`, `review`, `document`. Agents: `Codex`, `Claude Code`, `Gemini`, `Other MCP`. Packages require `human` permission and may additionally allow `agent`. MCP can resolve, inspect impacts, check fixtures, export, retrieve skill diffs and propose permitted runs. All catalog changes require a maintainer.

## Repository skill drafts

After a real investigation, use **Record investigation** (`diagnose`). Supply exactly:

- `id`, `repository`, `revision`, `failure` (the failure the fresh agent must rediscover).
- `reproduce`, `verify`: `{command,exitCode,output}` from observed runs. Reproduction must fail; verification must succeed. Explain relevant setup or corrective steps in observations and traces.
- `observations`: up to 12 observed command records; `traces`: 1–12 trace strings; `redactions`: 1–12 notes describing removed information.

Use `skill` with `{id,diagnostic,title}` to save a draft; `skillDiff` with `{id}` downloads an additive patch for `.agents/skills/<id>/SKILL.md`, including metadata, commands, traces and redacted output. Review the patch before applying it. No repository files are written by this module.

Have a fresh agent follow the draft in a clean workspace at the diagnostic revision, without the original chat. Record the actual result through `trial` with `{id,json:{workspace,revision,clean:true,withoutChat:true,failure,reproduce:{command,exitCode,output}}}`. The failure must match the diagnostic and the reproduction must fail. Trial reports and imported evidence remain explicitly **maintainer-reported**, not independently authenticated. The catalog cannot launch or attest a fresh agent.

Redact credentials **before** entry; common token/private-key patterns are rejected, but detection cannot guarantee complete redaction. Use `[REDACTED]` for credential values. Commands are evidence only and are never executed. Never store secrets in other catalog metadata either.

State is capped at 256 KiB: 96 component revisions, 96 workflow revisions, 64 overrides, 16 diagnostics and 16 skills, with additional depth, list and string limits. Imports merge atomically, reject conflicting immutable revisions and overrides, and validate all references. Export before reaching capacity; there is no deletion or reset operation in this module. Retain exports outside the workshop as needed.

Run `node --test catalog.test.mjs`. Run the integration tests with `node --test ../workshop.test.mjs`.
