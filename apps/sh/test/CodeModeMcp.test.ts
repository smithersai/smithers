import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import type { User } from "../src/protocol/Schemas.ts"
import { handleCodeModeMcp, type SandboxTerminalBridge } from "../worker/CodeModeMcp.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"

const maintainer: User = { id: "gh:1", login: "will", avatarUrl: "", role: "maintainer" }
const contributor: User = { id: "gh:2", login: "alice", avatarUrl: "", role: "user" }

const makeBridge = (): SandboxTerminalBridge => ({
  exec: (sandboxId, command) =>
    Effect.succeed({ exitCode: 0, output: `[${sandboxId}] ran: ${command}`, durationMs: 4 }),
  screen: (sandboxId) => Effect.succeed(`screen:${sandboxId}`),
  send: () => Effect.void,
})

describe("Smithers Code Mode MCP Server", () => {
  it("exposes compact search + execute tools and lets agents orchestrate sandboxes and stacked changesets", async () => {
    const hub = new HubCore({ admission: repositoryAdmission("smithersai/ghostty-effect"), store: makeMemoryHubStore() })
    const bridge = makeBridge()

    const listResp = await Effect.runPromise(
      handleCodeModeMcp(hub, bridge, maintainer, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      }),
    )
    const tools = (listResp.result as { tools: Array<{ name: string }> }).tools
    expect(tools.map((t) => t.name)).toEqual(["smithers_search", "smithers_execute"])

    const searchResp = await Effect.runPromise(
      handleCodeModeMcp(hub, bridge, maintainer, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "smithers_search", arguments: { query: "fork" } },
      }),
    )
    const searchText = (searchResp.result as { content: Array<{ text: string }> }).content[0]!.text
    expect(searchText).toContain("smithers.sandboxes.fork")

    // Execute a multi-step Code Mode program as contributor:
    // open repo -> fork -> exec command -> commit -> create changeset
    const execResp = await Effect.runPromise(
      handleCodeModeMcp(hub, bridge, contributor, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "smithers_execute",
          arguments: {
            code: `
              const main = await smithers.sandboxes.open({ kind: "repo", org: "smithersai", repo: "ghostty-effect" });
              const fork = await smithers.sandboxes.fork(main.id, "agent/add-tests");
              const run = await smithers.terminal.exec(fork.id, "pnpm test");
              await smithers.sandboxes.commit(fork.id, { sha: "aa11bb22", message: "test: ghostty wasm" });
              const cs = await smithers.changesets.create({ sandboxId: fork.id, title: "Add ghostty tests" });
              return { forkId: fork.id, exitCode: run.exitCode, changesetId: cs.id };
            `,
          },
        },
      }),
    )
    const payload = JSON.parse(
      (execResp.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { result: { forkId: string; exitCode: number; changesetId: string } }
    expect(payload.result.exitCode).toBe(0)
    expect(payload.result.changesetId).toMatch(/^cs-/)

    // Non-maintainer agent attempting to exec directly on main is rejected by policy
    const blockedExec = await Effect.runPromise(
      handleCodeModeMcp(hub, bridge, contributor, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "smithers_execute",
          arguments: {
            code: `
              const main = await smithers.sandboxes.open({ kind: "repo", org: "smithersai", repo: "ghostty-effect" });
              return await smithers.terminal.exec(main.id, "whoami");
            `,
          },
        },
      }),
    )
    expect((blockedExec.result as { isError?: boolean }).isError).toBe(true)
  })
})
