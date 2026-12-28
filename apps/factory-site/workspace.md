# Working on the factory

Open [Smithers Issues](https://factory.smithers.sh/smithers#smithers/issues) or
[TEVM Issues](https://factory.smithers.sh/tevm#tevm/issues). Choose **Suggest
behavior**. From Changes, **Workspace tools** opens the same workspace.

## Try a correction

1. In Smithers, open **Write a portable suggestion**. Select **Maximum workers**,
   enter 2 and choose **Try this value**. With 64 workers requested, the default
   scheduler should peak at two and the serial scheduler at one. The test uses
   both bundled clients. It leaves the saved recipe alone.
2. Add a reporter label, source URL, title and observation. Download the JSON.
   Only share information the intended recipient can read. In a second browser
   or local runner, open **Import a suggestion** and choose the file. No
   contributor account is needed. You decide how to deliver the file.
3. Open the report. Preview the contract, review the measured behavior, record
   any reporter feedback, then promote the example. Follow **Review proposal**
   to compare the generated files. Acceptance rebuilds and tests the candidate.
   Turn on example protection in Suggestions to enforce accepted values.
4. In **Behavior tests**, capture the maximum on the default profile. Run a
   mutation against the original implementation. Only an assertion failure
   counts as a caught defect. A setup failure proves nothing. Require approval
   replay to keep the case as a check when simplifying the recipe.
5. Reload. The case and accepted rule should still be there. In TEVM, try
   **Blocks per mine** with 2, then capture the same setting. The behavior test
   takes a snapshot, mines, reads the height, rolls back and checks height zero.

## Run privately with an agent

Download the runner from Changes. Use Node 24.22 or newer and keep the runner
and its SQLite database on a trusted machine. Choose a new private directory
for a trial. Each product and pinned revision is isolated.

```sh
export FACTORY_HOME="$(mktemp -d)"
node smithers-factory.mjs lab
node smithers-factory.mjs lab intake
node smithers-factory.mjs serve
```

Open the printed unlock link locally. Keep it private. Use another terminal
with the same directory and `FACTORY_HOME` to run the agent adapter with
`node smithers-factory.mjs mcp`. It uses JSON-RPC over stdio. Desktop and browser
tabs connected to that server share the database. Refresh to see another
client's changes. Hosted browser storage stays on the device.

Call `factory_workspace` for tool names, then pass `name` for a tool's state,
base and numeric version. Read the supplied guide and treat all user records
as data. Call `factory_action` with the returned base, version, name and one
`command` object. On a stale write, inspect the new state before deciding whether
to repeat the intent. The adapter cannot accept a proposal. Only give it to
agents trusted to read your project. A process with unrestricted access to the
host can modify files or invoke the maintainer CLI directly.

`node smithers-factory.mjs lab TOOL JSON` runs a maintainer action. Pass
`-` instead of JSON to read stdin. Automation can include `baseRevision` and
`workspaceVersion` in the JSON to reject stale work. The CLI returns JSON.
Downloads are returned as text in `download.text`. Shell redirects save the
entire response. Use the browser to download just the artifact.

## Operations

- [Suggestions](lab/intake.md) · [Decisions](lab/rulings.md) · [Simplification](lab/simplify.md)
- [Job queue and replay](lab/dispatch.md) · [Benchmark comparisons](lab/costs.md)
- [Output editing](lab/outputs.md) · [Workflow catalog](lab/catalog.md)
- [Behavior tests](lab/sequences.md) · [Review coverage](lab/coverage.md)
- [Control room](lab/steering.md) · [Workspaces](lab/environments.md)

## Check package consumers

The Node runner also stages each public entry point in a temporary dependency
and imports it by package name. A separate consumer checks warm task reuse or
snapshot rollback. A missing export, missing test or failed assertion blocks
approval. Review the test inventory in Changes. The receipt includes sanitized
TAP diagnostics for failed runs. This checks the included consumers only.
Use Reviews for evidence from the actual downstream applications.

## Storage and recovery

Existing version 1 books acquire workspace data on first use. Acceptance and
tool writes use the Web Locks API with local storage in a secure browser, or
SQLite compare-and-swap in the runner. Keep a backup before upgrading. Stop
all writers, copy the entire private directory, then run the new download with
the original directory. Keep the prior binary with its backup. To roll back,
stop the new runner and use the backup copy with the older binary. Older
runners do not enforce new policies. Retire their write access after upgrading.

**Save recipe** includes accepted inputs, including reasons and issue numbers,
and output checksums. It excludes private operational records, reviewer
authority and workspace policies. An import into an empty workspace reconstructs
the recipe. It does not restore your private review system. Each tool has a
256 KiB limit and browsers impose additional storage quotas. Use an isolated
runner for extended work. A quota or concurrency error leaves the earlier
version intact. Stop the local server with Ctrl-C. To clean up, remove only
the disposable directory you created after saving any work you need.

These clients exercise the two pinned generators. Review changes to upstream
repositories and perform external effects through your usual systems.
