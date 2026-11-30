import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { makeFetchHubClient } from "../src/client/HubClient.ts"
import type { Changeset, Sandbox } from "../src/protocol/Schemas.ts"
import { startLocalServer } from "../src/server/LocalServer.ts"
import { sha256Hex } from "../worker/citc/index.ts"

interface TreeEntry {
  readonly path: string
  readonly sha256?: string
  readonly kind: string
  readonly mode: number
}
interface RefReceipt { readonly repoId: string; readonly ref: string; readonly commitId: string }
interface SemanticReceipt {
  readonly file: { readonly path: string; readonly sha256: string; readonly text: string }
  readonly mainBefore: RefReceipt & { readonly tree: ReadonlyArray<TreeEntry> }
  readonly fork: RefReceipt & { readonly tree: ReadonlyArray<TreeEntry> }
  readonly application: { readonly changesetId: string; readonly status: string; readonly mainHead: string }
  readonly mainAfter: RefReceipt & { readonly tree: ReadonlyArray<TreeEntry> }
}

describe("changeset merge storage receipt (disposable loopback integration)", () => {
  let close: (() => Promise<void>) | undefined
  let dataDir: string | undefined

  afterEach(async () => {
    await close?.()
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
    close = undefined
    dataDir = undefined
  })

  it.each(["main", "trunk"])("lands the reviewed files on default ref %s and preserves them after restart", async (defaultBranch) => {
    const actor = "receipt-maintainer"
    const org = "receipt-fixture"
    const repo = `merge-${randomUUID()}`
    const slug = `${org}/${repo}`
    const file = { path: "merge-receipt.txt", text: "immutable fork content for merge receipt\n" }
    const expectedSha = sha256Hex(new TextEncoder().encode(file.text))
    dataDir = await mkdtemp(join(tmpdir(), "smithers-changeset-receipt-"))
    const serverOptions = {
      host: "127.0.0.1", port: 0, dataDir,
      publicApprovedRepositories: slug, repositoryProvisioners: actor,
      auth: {
        sessionSecret: "local-disposable-changeset-receipt-secret",
        githubClientId: "", githubClientSecret: "", allowDevLogin: true,
        maintainerLogins: new Set([actor]),
      },
    }
    let server = await startLocalServer(serverOptions)
    close = server.close
    expect(new URL(server.url).hostname).toBe("127.0.0.1")
    const login = await fetch(server.url + "/auth/github?login=" + actor + "&role=maintainer", { redirect: "manual" })
    expect(login.status).toBe(302)
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!
    // Guard every request against redirects or an accidental non-loopback destination.
    const localFetch: typeof fetch = async (input, init) => {
      const destination = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      if (destination.origin !== server.url) throw new Error("Regression requests must stay on the disposable loopback server")
      const headers = new Headers(init?.headers)
      headers.set("cookie", cookie)
      headers.set("origin", destination.origin)
      return fetch(input, { ...init, headers, redirect: "error" })
    }
    const client = makeFetchHubClient({ baseUrl: server.url, fetchImpl: localFetch })
    const json = async <T>(path: string, expectedStatus: number, init?: RequestInit): Promise<T> => {
      const headers = new Headers(init?.headers)
      if (init?.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json")
      const response = await localFetch(`${server.url}${path}`, { ...init, headers })
      expect(response.status, `${init?.method ?? "GET"} ${path}`).toBe(expectedStatus)
      return await response.json() as T
    }
    const readRef = (ref: string) => json<RefReceipt>(`/api/hub/v1/repos/${slug}/refs/${encodeURIComponent(ref)}`, 200)
    const readTree = async (commitId: string) =>
      (await json<{ entries: ReadonlyArray<TreeEntry> }>(`/api/hub/v1/repos/${slug}/commits/${commitId}/tree.json`, 200)).entries

    const provisioned = await json<{ id: string }>("/api/hub/v1/repos", 201, {
      method: "POST", body: JSON.stringify({ org, name: repo, visibility: "public", defaultBranch }),
    })
    expect(provisioned.id).toBe(slug)
    const mainBeforeRef = await readRef(defaultBranch)
    const mainBeforeTree = await readTree(mainBeforeRef.commitId)
    expect(mainBeforeTree).toEqual([])

    let otherHead: string | undefined
    if (defaultBranch !== "main") {
      const otherFile = await json<{ sha256: string }>("/api/hub/v1/blobs/auto", 201, {
        method: "PUT", headers: { "content-type": "application/octet-stream" }, body: "different branch",
      })
      const other = await json<{ commitId: string }>(`/api/hub/v1/repos/${slug}/commits`, 201, {
        method: "POST", body: JSON.stringify({
          targetRef: "main", baseCommitId: mainBeforeRef.commitId, message: "create ordinary main",
          delta: [{ path: "unrelated.txt", op: "put", sha256: otherFile.sha256, mode: 0o100644 }],
        }),
      })
      otherHead = other.commitId
    }

    const { sandbox: main } = await Effect.runPromise(client.openSandbox({ kind: "repo", org, repo }))
    expect(main.isMain).toBe(true)
    expect(main.repo?.defaultBranch).toBe(defaultBranch)
    const { sandbox: fork } = await Effect.runPromise(client.forkSandbox({ sourceSandboxId: main.id, branch: "receipt-change" }))
    expect(fork.isMain).toBe(false)
    expect(fork.parentSandboxId).toBe(main.id)
    const mounted = await json<{ mounts: { repoId: string; ref: string; baseCommitId: string }[] }>(
      `/api/hub/v1/sandboxes/${encodeURIComponent(fork.id)}`, 200,
    )
    expect(mounted.mounts).toHaveLength(1)
    const mount = mounted.mounts[0]!
    expect(mount.repoId).toBe(slug)
    expect(mount.baseCommitId).toBe(mainBeforeRef.commitId)
    expect(mount.ref).not.toBe(defaultBranch)

    const blob = await json<{ sha256: string }>("/api/hub/v1/blobs/auto", 201, {
      method: "PUT", headers: { "content-type": "application/octet-stream" }, body: file.text,
    })
    expect(blob.sha256).toBe(expectedSha)
    const committed = await json<{ commitId: string }>(`/api/hub/v1/repos/${slug}/commits`, 201, {
      method: "POST", body: JSON.stringify({
        targetRef: mount.ref, baseCommitId: mount.baseCommitId, expectedHeadCommitId: mount.baseCommitId,
        message: "fixture: immutable file on fork", delta: [{ path: file.path, op: "put", sha256: blob.sha256, mode: 0o100644 }],
      }),
    })
    expect(committed.commitId).toMatch(/^[a-f0-9]{40}$/)
    expect(committed.commitId).not.toBe(mainBeforeRef.commitId)
    const forkRef = await readRef(mount.ref)
    expect(forkRef.commitId).toBe(committed.commitId)
    const forkTree = await readTree(forkRef.commitId)
    expect(forkTree).toEqual([expect.objectContaining({ path: file.path, sha256: expectedSha, kind: "file", mode: 0o100644 })])
    expect(await readTree(mainBeforeRef.commitId)).toEqual(mainBeforeTree)
    const storedBlob = await localFetch(`${server.url}/api/hub/v1/blobs/${blob.sha256}`)
    expect(storedBlob.status).toBe(200)
    expect(await storedBlob.text()).toBe(file.text)

    const appCommit = await json<{ sandbox: Sandbox; commit: { sha: string } }>(
      `/api/sandboxes/${encodeURIComponent(fork.id)}/commit`, 201, {
        method: "POST", body: JSON.stringify({
          sha: committed.commitId, message: "fixture: immutable file on fork", author: actor, branch: fork.branch,
        }),
      },
    )
    expect(appCommit.commit.sha).toBe(committed.commitId)
    expect(appCommit.sandbox.headCommit?.sha).toBe(committed.commitId)
    const { changeset } = await json<{ changeset: Changeset }>("/api/changesets", 201, {
      method: "POST", body: JSON.stringify({ sandboxId: fork.id, title: "fixture: land immutable fork file" }),
    })
    expect(changeset.status).toBe("open")
    expect(changeset.commits.map((commit) => commit.sha)).toEqual([committed.commitId])

    const mainImmediatelyBeforeMerge = await readRef(defaultBranch)
    expect(mainImmediatelyBeforeMerge.commitId).toBe(mainBeforeRef.commitId)
    expect(await readTree(mainImmediatelyBeforeMerge.commitId)).toEqual(mainBeforeTree)

    // Maintainer handler exercised only inside this disposable fixture repository.
    const merged = await json<{ changeset: Changeset; mainSandbox: Sandbox }>(
      `/api/changesets/${encodeURIComponent(changeset.id)}/merge`, 200, { method: "POST" },
    )
    expect(merged.changeset.status).toBe("merged")
    expect(merged.mainSandbox.id).toBe(main.id)
    expect(merged.changeset.landReceipt?.headCommitId).toBe(committed.commitId)
    const observedChangesets = await Effect.runPromise(client.listChangesets(org, repo))
    expect(observedChangesets.find((entry) => entry.id === changeset.id)?.status).toBe("merged")

    // Independent storage reads use the same HTTP client path, never app metadata.
    const mainAfterRef = await readRef(defaultBranch)
    const mainAfterTree = await readTree(mainAfterRef.commitId)
    expect(await readTree(forkRef.commitId)).toEqual(forkTree)
    expect(mainAfterRef.commitId).not.toBe(mainBeforeRef.commitId)
    expect(mainAfterRef.commitId).toBe(merged.changeset.landReceipt?.landedCommitId)
    expect(merged.mainSandbox.headCommit?.sha).toBe(mainAfterRef.commitId)
    expect(mainAfterTree).toEqual(forkTree)
    const mainReceipt = (sha: string) => ({
      method: "POST", body: JSON.stringify({ sha, author: actor, branch: defaultBranch, message: "record main" }),
    })
    const mainCommitPath = `/api/sandboxes/${main.id}/commit`
    await json(mainCommitPath, 409, mainReceipt(mainBeforeRef.commitId))
    const verified = await json<{ commit: { sha: string }; sandbox: Sandbox }>(mainCommitPath, 201, mainReceipt(mainAfterRef.commitId))
    expect(verified.commit.sha).toBe(mainAfterRef.commitId)
    expect(verified.sandbox.commits.filter(commit => commit.sha === mainAfterRef.commitId)).toHaveLength(1)
    const { sandbox: reopened } = await Effect.runPromise(client.forkSandbox({ sourceSandboxId: main.id, branch: "reopen" }))
    const reopenedStorage = await json<{ mounts: Array<{ baseCommitId: string }> }>(`/api/hub/v1/sandboxes/${reopened.id}`, 200)
    expect(reopenedStorage.mounts[0]?.baseCommitId).toBe(mainAfterRef.commitId)
    await server.close()
    close = undefined
    server = await startLocalServer(serverOptions)
    close = server.close
    const replay = await json<{ changeset: Changeset; mainSandbox: Sandbox }>(
      `/api/changesets/${encodeURIComponent(changeset.id)}/merge`, 200, { method: "POST" },
    )
    expect(replay.changeset.landReceipt).toEqual(merged.changeset.landReceipt)
    expect(replay.mainSandbox.headCommit?.sha).toBe(mainAfterRef.commitId)
    expect(await readRef(defaultBranch)).toEqual(mainAfterRef)
    if (otherHead) expect((await readRef("main")).commitId).toBe(otherHead)
    expect(await readTree(mainAfterRef.commitId)).toEqual(mainAfterTree)
    const receipt: SemanticReceipt = {
      file: { ...file, sha256: expectedSha },
      mainBefore: { ...mainBeforeRef, tree: mainBeforeTree },
      fork: { ...forkRef, tree: forkTree },
      application: { changesetId: changeset.id, status: merged.changeset.status, mainHead: merged.mainSandbox.headCommit!.sha },
      mainAfter: { ...mainAfterRef, tree: mainAfterTree },
    }
    console.info("CHANGESET_STORAGE_RECEIPT", JSON.stringify(receipt))
    const artifact = process.env["SMITHERS_CHANGESET_RECEIPT_PATH"]
    if (artifact && defaultBranch === "main") await writeFile(artifact, `${JSON.stringify(receipt, null, 2)}\n`)
  })
})
