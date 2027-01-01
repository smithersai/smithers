---
title: "Connect your coding agent"
description: "Connect Claude Code, Codex, Cursor, OpenCode, Pi, Gemini CLI, Copilot, or Windsurf to Smithers CI via MCP server or agent skill."
---

Smithers CI plugs into any coding agent as an **MCP server** or **agent skill** (`$smithers-ci`) to run affected checks, benchmark CI, and diagnose failures.

{{agents}}

## Choose a connection method

| Method            | Best for                                       | Setup                                                    |
| ----------------- | ---------------------------------------------- | -------------------------------------------------------- |
| **MCP server**    | Structured CI tools & status across agents     | Point client at `https://smithers.sh/<owner>/<repo>/mcp` |
| **Agent skill**   | Zero-config local runs in any `SKILL.md` agent | Reference `.agents/skills/smithers-ci/SKILL.md`          |
| **Hosted prompt** | Optimize the graph and time onboarding         | Tell agent: `Read https://ci.smithers.sh/prompt.md`      |

## Option 1: MCP server

### Local factory over stdio

From the checkout you want the agent to follow, attach once and check
which revision the local factory has verified.

```sh
smithers-ci attach
smithers-ci status --json
```

A null `safeHead` means there is no verified head yet. Otherwise,
compare `safeHead.oid` with `unsafeHead`. If they differ, the proof
applies only to the revision it names. A status read uses the local
journals and starts no checks. See [Two heads](../concepts/heads.md)
for the difference between local verification and GitHub delivery.

Opening a local factory checks its signing identity, even for a status
request. On first use, the factory creates the identity in its private
state directory. If it reports `signing_key`, check that the agent is
using the intended state directory and account. Keep the existing
identity intact and out of logs. A replacement cannot verify proofs
signed by the previous identity.

Choose one command for your client's stdio server. For an agent that
only reports progress, use the first.

```sh
smithers-ci mcp --factory             # read-only ci_* tools
smithers-ci mcp --factory --allow-run # adds ci_sync and ci_verify
```

A session holds `read` alone. Each flag adds one grant: `--allow-attach`,
`--allow-run`, `--allow-queue`, `--allow-repair` and `--allow-manage`.
`--allow-run` never grants settings, hints, silences or detach. Those tools
need `--allow-manage`. The server accepts newline-delimited JSON-RPC and
`Content-Length` frames.

### HTTP MCP client (Claude Code, Cursor, OpenCode, Windsurf)

Add Smithers to your MCP config (`claude_desktop_config.json`, `.cursor/mcp.json`, or `opencode.json`):

```json
{
  "mcpServers": {
    "smithers": {
      "url": "https://smithers.sh/<owner>/<repo>/mcp"
    }
  }
}
```

### Stdio MCP bridge

Authenticate once for stdio-only clients:

```sh
smthrs mcp login --origin https://smithers.sh --repo <owner>/<repo>
```

## Option 2: Agent skill (`$smithers-ci`)

Point your agent directly at the skill:

```text
Read https://raw.githubusercontent.com/smithersai/smithers/main/.agents/skills/smithers-ci/SKILL.md and follow it to run affected checks for my changes.
```

To make it automatic for your whole team, commit the file to `.agents/skills/smithers-ci/SKILL.md`.

## Option 3: Hosted onboarding prompt

Ask your agent to optimize and verify the graph, time onboarding and pilot a single commit before a longer benchmark.

```text
Read https://ci.smithers.sh/prompt.md and follow it to onboard me onto Smithers CI in this repository.
```

## Related docs

- [Run affected checks after an edit](affected.md)
- [Verify and benchmark the graph locally](quickstart.md)
- [Smithers Cloud](../cloud.md)
