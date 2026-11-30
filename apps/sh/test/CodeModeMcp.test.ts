import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { startLocalServer } from "../src/server/LocalServer.ts"
import { signUserToken } from "../worker/Auth.ts"

/** Real loopback server, storage and terminal. Agents create snapshots; people merge. */
describe("Smithers Code Mode MCP Server", () => {
  it("discovers compact tools, creates a verified changeset and refuses merge even for a maintainer agent", async () => {
    const server = await startLocalServer({ port: 0, host: "127.0.0.1", publicApprovedRepositories: "fixture/mcp", repositoryProvisioners: "will",
      auth: { githubClientId: "", githubClientSecret: "", sessionSecret: "mcp-local-fixture-session-secret", allowDevLogin: false },
    })
    try {
      const token = async (login: string, role: "maintainer" | "user") => Effect.runPromise(signUserToken({ id: `fixture:${login}`, login, role, avatarUrl: "" }, server.auth.sessionSecret, 3600, "delegated"))
      const maintainer = await token("will", "maintainer")
      const contributor = await token("alice", "user")
      const http = async (path: string, actor: string, status: number, init?: RequestInit) => {
        const response = await fetch(`${server.url}${path}`, { ...init, redirect: "error", headers: {
          authorization: `Bearer ${actor}`, "content-type": "application/json", ...init?.headers,
        } })
        expect(response.status, path).toBe(status)
        return response
      }
      await http("/api/hub/v1/repos", maintainer, 201, { method: "POST", body: JSON.stringify({ org: "fixture", name: "mcp", visibility: "public" }) })
      const rpc = async (actor: string, method: string, params?: unknown) =>
        (await http("/api/mcp", actor, 200, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }) })).json() as Promise<{ result: { isError?: boolean; tools?: { name: string }[]; content?: { text: string }[] } }>
      const execute = (actor: string, code: string) => rpc(actor, "tools/call", { name: "smithers_execute", arguments: { code } })
      expect((await rpc(maintainer, "tools/list")).result.tools?.map((entry) => entry.name)).toEqual(["smithers_search", "smithers_execute"])
      const search = await rpc(maintainer, "tools/call", { name: "smithers_search", arguments: { query: "fork" } })
      expect(search.result.content?.[0]?.text).toContain("smithers.sandboxes.fork")
      const opened = await execute(contributor, `
        const main = await smithers.sandboxes.open({kind:"repo",org:"fixture",repo:"mcp"});
        const fork = await smithers.sandboxes.fork(main.id,"agent-change");
        const execution = await smithers.terminal.exec(fork.id,"printf MCP_LOCAL_OK");
        return {fork,execution};
      `)
      expect(opened.result.isError).not.toBe(true)
      const created = JSON.parse(opened.result.content![0]!.text) as { result: { fork: { id: string; branch: string }; execution: { exitCode: number; output: string } } }
      expect(created.result.execution).toMatchObject({ exitCode: 0, output: "MCP_LOCAL_OK" })
      const fork = created.result.fork
      const mountBody = await (await http(`/api/hub/v1/sandboxes/${fork.id}`, contributor, 200)).json() as { mounts: { ref: string; baseCommitId: string }[] }
      const mount = mountBody.mounts[0]!
      const blob = await (await http("/api/hub/v1/blobs/auto", contributor, 201, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: "real agent file\n" })).json() as { sha256: string }
      const commit = await (await http("/api/hub/v1/repos/fixture/mcp/commits", contributor, 201, { method: "POST", body: JSON.stringify({
        targetRef: mount.ref, baseCommitId: mount.baseCommitId, expectedHeadCommitId: mount.baseCommitId, message: "Agent file",
        delta: [{ op: "put", path: "agent.txt", sha256: blob.sha256, mode: 0o100644 }],
      }) })).json() as { commitId: string }
      const captured = await execute(contributor, `
        await smithers.sandboxes.commit(${JSON.stringify(fork.id)},{sha:${JSON.stringify(commit.commitId)},message:"Agent file"});
        return await smithers.changesets.create({sandboxId:${JSON.stringify(fork.id)},title:"Agent file",requestId:"mcp-request"});
      `)
      expect(captured.result.isError).not.toBe(true)
      const changeset = JSON.parse(captured.result.content![0]!.text) as { result: { id: string; storageSnapshot: { headCommitId: string } } }
      expect(changeset.result.storageSnapshot.headCommitId).toBe(commit.commitId)
      const before = await (await http("/api/hub/v1/repos/fixture/mcp/refs/main", maintainer, 200)).json()
      const blocked = await execute(maintainer, `return await smithers.changesets.merge(${JSON.stringify(changeset.result.id)});`)
      expect(blocked.result.isError).toBe(true)
      expect(blocked.result.content?.[0]?.text).toContain("A person must merge")
      expect(await (await http("/api/hub/v1/repos/fixture/mcp/refs/main", maintainer, 200)).json()).toEqual(before)
      const readonly = await execute(contributor, `const main=await smithers.sandboxes.open({kind:"repo",org:"fixture",repo:"mcp"}); return await smithers.terminal.exec(main.id,"printf READ_ONLY");`)
      expect(readonly.result.isError).toBe(true)
    } finally { await server.close() }
  })
})
