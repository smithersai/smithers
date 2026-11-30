import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { makeFetchHubClient } from "../src/client/HubClient.ts"
import { startLocalServer } from "../src/server/LocalServer.ts"
import { deriveCitcHubSecret } from "../worker/CitcBridge.ts"
import { signAuthToken } from "../worker/citc/index.ts"
it("projects two scoped native commits without app hooks and preserves explicit history in capture", async () => {
  const actor = "projection-owner"
  const repo = `repo-${randomUUID()}`
  const slug = `projection/${repo}`
  const secret = "disposable-projection-integration-secret"
  const directory = await mkdtemp(join(tmpdir(), "sh-native-projection-"))
  const options = {
    host: "127.0.0.1",
    port: 0,
    dataDir: directory,
    publicApprovedRepositories: slug,
    repositoryProvisioners: actor,
    auth: {
      sessionSecret: secret,
      githubClientId: "",
      githubClientSecret: "",
      allowDevLogin: true,
      maintainerLogins: new Set([actor]),
    },
  }
  let server = await startLocalServer(options)
  try {
    const login = await fetch(server.url + "/auth/github?login=" + actor + "&role=maintainer", {
      redirect: "manual",
    })
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!
    const appFetch: typeof fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      if (url.origin !== server.url) throw new Error("Disposable fixture must remain loopback")
      const headers = new Headers(init?.headers)
      headers.set("cookie", cookie)
      headers.set("origin", server.url)
      return fetch(input, { ...init, headers, redirect: "error" })
    }
    let client = makeFetchHubClient({ baseUrl: server.url, fetchImpl: appFetch })
    const provision = await appFetch(server.url + "/api/hub/v1/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ org: "projection", name: repo, visibility: "public" }),
    })
    expect(provision.status).toBe(201)
    const main = (await Effect.runPromise(client.openSandbox({ kind: "repo", org: "projection", repo })))
      .sandbox
    const fork = (await Effect.runPromise(client.forkSandbox({ sourceSandboxId: main.id }))).sandbox
    await Effect.runPromise(
      client.recordCommit(fork.id, {
        sha: "historical-display-label",
        message: "Historical explicit entry",
        author: actor,
        branch: fork.branch,
      }),
    )
    const issuedAt = Date.now()
    const token = signAuthToken(deriveCitcHubSecret(secret), {
      actor,
      sandbox: fork.id,
      repos: [slug],
      iatMs: issuedAt,
      expMs: issuedAt + 60000,
    })
    const native = async (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headers.set("authorization", "Bearer " + token)
      const response = await fetch(server.url + "/api/hub/v1/" + path, {
        ...init,
        headers,
        redirect: "error",
      })
      expect(response.status).toBeLessThan(300)
      return response.json()
    }
    const mounted = await native("sandboxes/" + fork.id)
    const mount = mounted.mounts[0]
    let generation = mounted.generation
    let base = mount.baseCommitId
    const expected: Array<{
      commitId: string
      message: string
    }> = []
    // No app GET/recordCommit occurs between these native requests.
    for (let index = 0; index < 2; index++) {
      const blob = await native("blobs/auto", {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: "native file " + index,
      })
      const committed = await native(`repos/${slug}/commits`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetRef: `stacks/${actor}/${fork.id}`,
          baseCommitId: base,
          expectedHeadCommitId: base,
          expectedGeneration: generation,
          message: "Native commit " + index,
          delta: [{ path: `native-${index}.txt`, op: "put", sha256: blob.sha256, mode: 0o100644 }],
        }),
      })
      expected.push(committed)
      base = committed.commitId
      generation = committed.sandboxGeneration
    }
    const assertProjection = async () => {
      const detail = await Effect.runPromise(client.getSandbox(fork.id))
      expect(detail.storageHeadCommitId).toBe(base)
      expect(detail.headCommit?.sha).toBe(base)
      for (const commit of expected)
        expect(detail.commits).toContainEqual(
          expect.objectContaining({ sha: commit.commitId, message: commit.message }),
        )
      expect(detail.commits).toContainEqual(expect.objectContaining({ sha: "historical-display-label" }))
      const list = await Effect.runPromise(client.listSandboxes({ org: "projection", repo }))
      expect(list.sandboxes.find((sandbox) => sandbox.id === fork.id)?.headCommit?.sha).toBe(base)
    }
    await assertProjection()
    const changeset = await Effect.runPromise(
      client.createChangeset({
        sandboxId: fork.id,
        title: "Review native commits",
        requestId: "native-projection",
      }),
    )
    for (const commit of expected)
      expect(changeset.commits).toContainEqual(
        expect.objectContaining({ sha: commit.commitId, message: commit.message }),
      )
    expect(changeset.commits).toContainEqual(expect.objectContaining({ sha: "historical-display-label" }))
    expect(changeset.storageSnapshot?.headCommitId).toBe(base)
    await server.close()
    server = await startLocalServer(options)
    client = makeFetchHubClient({ baseUrl: server.url, fetchImpl: appFetch })
    await assertProjection()
  } finally {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 30000)
