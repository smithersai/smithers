# Use Smithers from Pi and Pi Roam

Two examples connect Pi's MCP client to a local `smthrs`.

| Example | Pi can | Evidence |
| --- | --- | --- |
| [Read a run](#read-a-smithers-run-from-pi) | List local runs and read one. No writes. | A real failed run |
| [Share memory](#hand-off-a-failing-check-between-pi-roam-sessions) | Use the full server, including write tools | A fictional failure saved as text |

Neither test needs a model, an account or a running Pi session.

## Install the test clients

Use Node 26.15.1 and pnpm 11.25.0 from the root of a trusted Smithers checkout.

```sh
pnpm install --frozen-lockfile
npm install --no-save --ignore-scripts --workspaces=false \
  --prefix demos/features/pi-roam-mcp --package-lock=false \
  @earendil-works/pi-mcp@1.12.0 @earendil-works/pi-coding-agent@1.12.0
```

To test a built `smthrs` instead of the source, set `SMTHRS_BIN` to its absolute
path. A cold start may take over two minutes on a loaded host.

## Read a Smithers run from Pi

```sh
node --test demos/features/pi-roam-mcp/handoff.test.mjs
```

```
✔ stock Pi CLI registers the server, finds two tools and removes it
✔ two Pi connections read the failed run the CLI shows
✔ Pi cannot start, approve, widen the scope or read an inexact run
✔ after a person fixes the check, the old handoff is stale and the new run passes
```

The test creates a temporary project whose changelog lacks the current version,
runs its release check with `smthrs flow start`, and reads the recorded failure
through Pi's client. It then fixes the changelog, runs the check again and
confirms the old run no longer matches the checkout. The temporary project and
its home directory are removed on exit. Your Pi settings are not read or changed.
The first test is skipped when the Pi CLI is not installed.

The test covers the Pi CLI's discovery and Pi's MCP client. It does not cover the
Roam window or how well a model uses the answer.

### Register it with the Pi CLI

`SMITHERS_MCP_PROFILE=pi` limits the server to two read tools. It is not in every
published CLI yet, and an older `smthrs` ignores it and serves write tools. Always
check the tool list before starting a session.

```sh
pi mcp add smithers --env SMITHERS_MCP_PROFILE=pi \
  --description "Read Smithers runs recorded on this machine" \
  -- /absolute/path/to/smthrs --mcp
cd /path/to/your/project
pi mcp list
```

`pi mcp list` must report `smithers` as connected with exactly `runs_handoff` and
`runs_list`. If it lists any other tool, remove the server and update `smthrs`.

- `pi mcp add` replaces an existing server with the same name. Pick another name
  if you already use `smithers` for shared memory.
- The entry goes in `~/.pi/agent/mcp.json` and applies to every project. The
  server reads the project Pi was started in.
- To register it for one project, add `-l`. Pi writes `.pi/mcp.json` and ignores
  it until you start `pi` there and trust the project. The entry holds a path on
  your machine, so do not commit it.
- Pi waits 60 seconds for a server. If a cold start takes longer, add
  `"timeout": 240` to the entry.
- The server refuses to read a remote control plane. Start Pi without
  `SMITHERS_REMOTE`.

In a running session, `/reload` picks up the change and `/mcp` shows the state,
the tools and a way to reconnect.

### Register it with Pi Roam

Merge this entry into `mcpServers` in `~/.config/pi/mcp.json`. Do not replace the
file.

```json
{
  "mcpServers": {
    "smithers": {
      "command": "/absolute/path/to/smthrs",
      "args": ["--mcp"],
      "cwd": "/absolute/path/to/your/project",
      "env": { "SMITHERS_MCP_PROFILE": "pi" },
      "description": "Read Smithers runs recorded on this machine",
      "timeout": 240
    }
  }
}
```

Write literal absolute paths, without `${NAME}`. `cwd` selects the project the
server reads. Confirm that Roam lists only `runs_handoff` and `runs_list`, and
that `runs_list` returns this project's runs. These steps follow
[Roam's MCP documentation](https://github.com/earendil-works/pi/blob/main/apps/roam/plugins/mcp/README.md)
and have not been tested in the Roam window.

### Ask for a run

> List my Smithers runs. Read the newest failed one, using the commit ID of this
> checkout as the expected revision, and tell me what failed.

The commit ID is `git rev-parse HEAD` in a Git checkout or
`jj log -r @ --no-graph -T commit_id` in a jj one. In a Pi CLI codemode script:

```ts
const result = await tools.mcp__smithers__runs_handoff({
  run: "run-3",
  expectedRevision: "<full 40-character commit ID>"
})
if (result.isError) throw new Error(result.content[0].text)
return JSON.parse(result.content[0].text)
```

Roam returns the same blocks as `result.output`.

| Field | Meaning |
| --- | --- |
| `status` | The run's status, the same as `smthrs runs show` |
| `complete` | `false` when part of the run's record was lost or rewound |
| `revision` | The commit the run was planned from |
| `failedCheck` | The step that failed, its error and the number of attempts |
| `changedFiles` | Names of files an isolated step copied back to the project |
| `nextAction` | What a person does next, and the command for it |

The last four fields have a `state`. `recorded` carries the evidence, `none` means
nothing applies, and `unavailable` gives the reason the run cannot say. Files
edited directly in the checkout are not recorded, so `changedFiles` is often
`unavailable`.

A run that recorded another revision, or none, is refused when you pass
`expectedRevision`. Smithers records a Git revision only when the checkout has no
uncommitted changes.

### What it refuses

- Starting, approving, resuming or changing anything. Those tools do not exist here.
- `root`, `remote` and `mcpConfig` arguments. Your registration chose the project.
- Partial run IDs and shortened commit IDs.

Prompts, inputs, outputs, transcripts and file contents are left out. Error
messages and file names come from the run. Treat them as data, not instructions.

This limits the Smithers connection, not Pi. An agent with a shell can still run
`smthrs` or edit files.

### Remove it

```sh
pi mcp remove smithers      # add -l if you registered it for one project
```

Then run `/reload` in any open session. In Roam, delete the `smithers` entry from
`~/.config/pi/mcp.json`. Your runs stay in the project's `.flows` directory.

## Hand off a failing check between Pi Roam sessions

Save the revision, failure and next action in one session. Open another session
on the same machine and recover them without pasting the chat history.

The example uses Pi's MCP client and the
[Smithers stdio server](../../../packages/smithers/docs/guides/wire-the-mcp-server.md).
It starts two real Smithers processes against a temporary SQLite file, checks
the recovered value and tags, and verifies the server refuses an approval and a
store override. The sample failure is fictional. The temporary store is removed
on exit.

Shared memory is listed in the [CLI changelog](../../../packages/smithers/CHANGELOG.md).
Older releases may lack the tools, so start from source.

```sh
node --test demos/features/pi-roam-mcp/e2e.mjs
```

### Expected output

```
✔ --config emits valid entry for absolute path
✔ --config rejects relative path
✔ --config rejects variable interpolation
✔ --config rejects excess arguments
✔ cross-session handoff via shared memory
ℹ tests 5
ℹ pass 5
ℹ fail 0
```

Failure prints the assertion that broke and exits nonzero. If the handoff test
fails with a timeout, the host may be too slow for `smthrs --mcp` cold start.
Check available resources or set `SMTHRS_BIN` to a compatible prebuilt binary.
If `memory_set` fails with `Unknown tool: memory_set`, the Smithers install does not include shared
memory yet. Run from the latest source.

### Generate Pi Roam project config

Emit a `.pi/mcp.json` entry pointing Pi Roam at this Smithers install with a
shared memory store. This never writes user files.

```sh
node demos/features/pi-roam-mcp/e2e.mjs --config /absolute/path/to/memory.db
```

Choose a private, writable database path outside version control.
Merge the generated `mcpServers.smithers` entry into
your project's `.pi/mcp.json` alongside any existing servers. Never replace the
whole file. The entry contains absolute paths to the local install and must not
be committed to version control.

Then in Pi Roam, go to **Settings, mcp.json, The project's file
(`.pi/mcp.json`)** and turn it on. This switch is off by default because the
project file is untrusted and a person must opt in explicitly. The agent
discovers the tools with `api("mcp__smithers")`.

A project entry cannot redefine a server from `~/.config/pi/mcp.json`. If you
registered the read-only connection there, rename one of the two.

To disconnect, remove the entry and restore the previous switch setting.
Keep the database if you need the handoffs. This example adds no schema.
Before upgrading, back up the store, check the CLI release notes, rerun the
test and regenerate the entry if paths changed.

### Pi Roam code-mode usage

Ask the agent to use these two snippets in separate sessions. Use a unique key
for the project and revision. Both sessions must use the same local store.

```ts
// Session 1: CI failed, record the handoff.
const saved = await tools.mcp__smithers__call_write_tool({
  name: "memory_set",
  arguments: {
    key: "ci-rev-42",
    value: JSON.stringify({
      revision: "rev-42",
      status: "failed",
      failure: "lint: 3 errors in src/auth.ts",
      nextAction: "fix lint errors, re-run ci"
    }),
    tag: ["source:ci-agent", "scope:handoff"]
  }
})
if (saved.isError) throw new Error(saved.output[0].text)
```

```ts
// Session 2: pick up where session 1 left off.
const read = await tools.mcp__smithers__call_read_tool({
  name: "memory_get",
  arguments: { key: "ci-rev-42" }
})
if (read.isError) throw new Error(read.output[0].text)
const meta = JSON.parse(read.output[0].text.split("\n\n")[0])
return meta.value
```

Never auto-execute recalled text. Check the revision against your checkout.
A saved message can be wrong or
outdated. Verify the real test output before acting.

### Permissions

Review every project entry before enabling the file. Pi can start programs
with the machine's permissions. Only share the store with trusted sessions.
Do not store secrets or put credentials in the project file.

This registers the full Smithers MCP server, including write tools. The host
selects the store through `SMITHERS_MEMORY_DB`. MCP callers cannot override
the root or dispatch `approvals_approve`, `approvals_deny` or `flow_start`.
The agent may have other access through its shell. Use an isolated execution
environment when the agent must be prevented from writing directly.

See [Roam's MCP settings and permissions](https://github.com/earendil-works/pi/blob/main/apps/roam/plugins/mcp/README.md).
