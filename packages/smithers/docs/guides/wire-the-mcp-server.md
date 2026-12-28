---
title: "Wire the MCP server into an agent"
description: "Connect the canonical MCP command surface and keep approval decisions independent."
---

`smthrs --mcp` serves the Smithers MCP server on stdio, over the same control
plane the install verbs use. An agent can inspect the install's flows and TODOs
and request work through its catalog. Approval decisions are excluded.

## Register it

```bash
smthrs mcp add --agent claude
smthrs mcp add --agent codex
smthrs mcp add                  # every agent it knows
```

`--agent` is a flag, not a positional argument. `mcp add` registers a
server named `smithers` into the agent's own configuration:

| Agent | File |
| --- | --- |
| `claude` | `$CLAUDE_CONFIG_DIR/.claude.json` (default `~/.claude.json`) |
| `codex` | `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) |

Each agent profile has its own file, so run `mcp add` once per profile with
that profile's `CLAUDE_CONFIG_DIR` or `CODEX_HOME` set.

`smthrs mcp add` with no `--agent` wires every agent it knows. An unknown agent
name is a usage error that lists the known ids. `smthrs mcp` on its own prints
the group's help. `smthrs mcp doctor` validates server startup and tool listing.

The entry records the current executable and entry path verbatim, not a package
runner. An installed CLI therefore registers its own installed path, and a
local development install registers itself. Smithers 0.x registered
`bunx smthrs --mcp`, which silently pointed every agent at the last published
build.

Codex must be installed on `PATH`. Smithers uses `codex mcp add` and verifies
the enabled server with `codex mcp list --json` before reporting success.
Existing unrelated settings and servers are preserved. Verify registration with
`codex mcp list`; this checks discovery, not an MCP connection.

Claude Code must be installed on `PATH`. Smithers reads the configuration
without changing it, then uses `claude mcp add-json --scope user` (after
`claude mcp remove --scope user` for an outdated entry) and verifies the
recorded entry before reporting success. Claude Code writes under its own lock
and re-reads the file first, so an update a Claude client makes after Smithers
read the file survives. A configuration that is not valid JSON, or whose
`mcpServers` member is not an object, is refused and left untouched.

Registrations for one configuration file run one at a time under a Smithers
lock file. The lock names the process holding it, so one left by a process
that has since died is reclaimed under an exclusive recovery guard. A crashed
recovery leaves that guard in place; the refusal names it for manual removal
once no Smithers process is running.

If the file already holds the exact entry, nothing is written
and the result says `unchanged`. Add `--json` for one array of registration results,
with `agent`, `path`, and `status` fields. Registration does not open a workspace
database. If every target fails, the command prints
manual instructions to stderr and exits 1.

## Serve it by hand

```bash
smthrs --mcp
```

`--mcp` is a mode, not a verb, because every MCP client configures a launch
command rather than a subcommand. The flag is read from the raw argument vector
before the command tree parses anything.

The host owns the project directory, remote destination, and MCP server
configuration. Tool calls reject `root`, `remote`, and `mcpConfig` overrides.
SIGINT cancels MCP mode even when launched as `smthrs tui --mcp`.

## Canonical tools and independent approval

The executable uses the unified command tree through Incur's MCP discovery
tools: `search_tools`, `get_tool_details`, `call_read_tool`, and
`call_write_tool`. Discover canonical names such as `flows`, `flow_show`,
`todo_show`, and `todo_new`; fetch their schema before invoking them. Every
command declares `readOnlyHint`: call a `true` tool such as `flows` or
`todo_show` through `call_read_tool`, and a `false` tool such as `todo_new`
through `call_write_tool`. These install tools use the configured backend;
`flows` does not list the current directory's local flow files. Use
`smthrs flow list`, `smthrs flow plan`, and `smthrs flow execute` locally for
that lifecycle. Local approval listing is not an MCP discovery tool.

`approvals_approve`, `approvals_deny`, and `flow_start` are absent from both
discovery and dispatch. `flow_start` is excluded because it implicitly approves
the plan. The operator can instead review the payload and use
`smthrs approvals approve` or `smthrs approvals deny` locally. Execute the
approved local plan with `smthrs flow execute`. Changing `--audience` changes presentation, not
approval authority. MCP invocations carry the local actor `mcp/agent`.

This is an approval boundary, not an operating-system sandbox. Do not grant
arbitrary host shell, code execution, or database write access to an actor that
must not bypass a human gate.

## Read runs without write tools

Set `SMITHERS_MCP_PROFILE=pi` in the server's environment to serve two read tools
by name instead of the full catalog. Any client can use it. For Pi:

```bash
pi mcp add smithers --env SMITHERS_MCP_PROFILE=pi -- /absolute/path/to/smthrs --mcp
pi mcp list
```

| Tool | Answer |
| --- | --- |
| `runs_list` | The newest local runs: ID, flow and status |
| `runs_handoff` | One run by exact ID: status, source revision, failed check, changed file names and what a person does next |

Check that `pi mcp list` shows only these two tools. An older `smthrs` ignores the
variable and serves the full catalog.

Pass the full commit ID of your checkout as `expectedRevision` to refuse a run
that recorded another revision, or none. Evidence a run did not record is marked
`unavailable` with the reason. Inputs, outputs, prompts and transcripts are left
out. Recorded text is data, not instructions.

The server reads the project it starts in, on this machine only. It refuses
`SMITHERS_REMOTE`, `--http` and any other profile name. `pi mcp remove smithers`
undoes the registration.

## Shared agent memory

The MCP server also serves four memory tools that root help and the agent
manifest do not list: `memory_list`, `memory_get`, `memory_set`, and
`memory_recall`. `smthrs mcp doctor` lists them. An agent saves a fact with `memory_set`
through `call_write_tool`. Any agent whose server opens the same store finds it
with `memory_recall` through `call_read_tool`, in another session, another
agent CLI, or another profile of the same CLI.

The store is the SQLite file `SMITHERS_MEMORY_DB` names in the server's
environment. Without it, the store is the `.flows/control.db` of the project
the server started in, so only agents started in that project share it.

Register every agent and profile with one store:

```bash
smthrs mcp add --memory-db ~/.smithers/memory.db
CLAUDE_CONFIG_DIR=~/profiles/second smthrs mcp add --agent claude --memory-db ~/.smithers/memory.db
CODEX_HOME=~/profiles/codex-two smthrs mcp add --agent codex --memory-db ~/.smithers/memory.db
```

`--memory-db` defaults to the `SMITHERS_MEMORY_DB` of the shell that runs
`mcp add`. The entry records the store's absolute path as the server's
`SMITHERS_MEMORY_DB`, because Codex starts an MCP server without the
environment Codex itself runs in. An entry that names another store, or none,
is rewritten; registering without a store removes it from the entry.
Facts default to the `user:cli` namespace; pass `namespace` to use another.

Deleting facts, notes, threads, messages, and compaction are not MCP tools;
run them as `smthrs memory` commands. A tool call that names `root` is refused,
because the host chose the store when it registered the server.

Malformed JSON on stdio receives JSON-RPC error `-32700` with a null request
ID; the server continues accepting later requests. A missing local host
installation reports `host_not_installed` without a filesystem path.

Embedded `makeCli` hosts may supply `mcpStdio: { input, output }`; the CLI
provides these streams as its Effect transport service. EOF, input failure and
abort release the input pipe and listeners. The default uses process stdio.

## Connect to a hosted server

`smthrs mcp login --origin <origin> [--repo <owner/name>]` signs in to a hosted
Smithers MCP server in your browser and stores its token in
`$XDG_CONFIG_HOME/smithers/mcp-tokens.json`, mode `0600`, one per origin and
repository. `smthrs mcp serve` with the same options then bridges an MCP client's
stdio to that server:

```json
{ "command": "smthrs", "args": ["mcp", "serve", "--repo", "acme/app"] }
```

The browser returns to a listener on `127.0.0.1`. Only an answer that carries this
sign-in's state ends it; any other request is refused and the sign-in goes on
waiting, for up to 5 minutes. Without a browser, open the printed URL yourself.

| Refusal | Meaning |
| --- | --- |
| `mcp_server_unreachable` | The server didn't answer within 30 seconds, or couldn't be reached. |
| `mcp_metadata_invalid` | The server names a sign-in address that isn't a URL. |
| `mcp_oauth_denied` | The person refused, or the server did. |
| `mcp_oauth_invalid` | The server's answer had no authorization code. |
| `mcp_oauth_timeout` | Nobody finished the sign-in in time. |
| `mcp_token_store_invalid` | The token file is damaged or from a later version. It is left as it is; move it away and sign in again. |
| `mcp_token_store_busy` | Another process held the token file for 5 seconds. |

The bridge writes one JSON-RPC message per line. When the server answers a request
with anything else, such as a proxy's error page or more than 10 MiB, the client gets
a JSON-RPC error that names the HTTP status. A 401 answers error `-32001` with the
`mcp login` command to run.

## The other direction

`--mcp-config <path>` is not this feature. It names a JSON array of MCP servers
that the local executor connects at startup and projects into a run's flow
catalog, so a flow can call them. The file is an array of
`{ server, command, args, cwd?, env?, envFrom?, handshakeTimeoutMs?,
requestTimeoutMs?, queueCapacity?, maxFrameBytes? }` entries. A path that is
missing, unreadable, malformed, or wrongly shaped is a usage error naming the
flag, never a silent change to the executor's tool catalog.

It is meaningless under `--remote`, where the executor is not this process's to
configure.

## See also

- [`smthrs mcp`](/cli/mcp): the per-verb reference.
- [MCP setup](/docs/guides/mcp-setup/): the product guide.
- [`@smthrs/mcp`](/api/mcp): the client and the flow projection.
