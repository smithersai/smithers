import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { afterAll, describe, expect, it } from "vitest"
import { makeFetchHubClient } from "../src/client/HubClient.ts"
import type { Changeset, Sandbox, User } from "../src/protocol/Schemas.ts"
import { startLocalServer } from "../src/server/LocalServer.ts"
import { signUserToken } from "../worker/Auth.ts"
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

/**
 * Uses the existing local HTTP host, real app client and CitC storage; no mocks or
 * external services. The first case owns all setup and HTTP receipt assertions.
 * TEST-5 applies only to the second case's final storage-content assertion.
 */
describe("changeset merge storage receipt (disposable loopback integration)", { concurrent: false, shuffle: false }, () => {
  let close: (() => Promise<void>) | undefined
  let dataDir: string | undefined
  let receipt: SemanticReceipt | undefined

  afterAll(async () => {
    await close?.()
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  })

  it("requires real provisioning, fork commit, app receipt, changeset and merge HTTP receipts", async () => {
    const actor = "receipt-maintainer"
    const org = "receipt-fixture"
    const repo = `merge-${randomUUID()}`
    const slug = `${org}/${repo}`
    const file = { path: "merge-receipt.txt", text: "immutable fork content for merge receipt\n" }
    const expectedSha = sha256Hex(new TextEncoder().encode(file.text))
    dataDir = await mkdtemp(join(tmpdir(), "smithers-changeset-receipt-"))
    const server = await startLocalServer({
      host: "127.0.0.1", port: 0, dataDir,
      publicApprovedRepositories: slug, repositoryProvisioners: actor,
      auth: {
        sessionSecret: "local-disposable-changeset-receipt-secret",
        githubClientId: "", githubClientSecret: "", allowDevLogin: false,
        maintainerLogins: new Set([actor]),
      },
    })
    close = server.close
    expect(new URL(server.url).hostname).toBe("127.0.0.1")
    const person: User = { id: "fixture:maintainer", login: actor, role: "maintainer", avatarUrl: "" }
    const token = await Effect.runPromise(signUserToken(person, server.auth.sessionSecret))
    // Guard every request against redirects or an accidental non-loopback destination.
    const localFetch: typeof fetch = async (input, init) => {
      const destination = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      if (destination.origin !== server.url) throw new Error("Regression requests must stay on the disposable loopback server")
      return fetch(input, { ...init, redirect: "error" })
    }
    const client = makeFetchHubClient({ baseUrl: server.url, token, fetchImpl: localFetch })
    const json = async <T>(path: string, expectedStatus: number, init?: RequestInit): Promise<T> => {
      const headers = new Headers(init?.headers)
      headers.set("authorization", `Bearer ${token}`)
      if (init?.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json")
      const response = await localFetch(`${server.url}${path}`, { ...init, headers })
      expect(response.status, `${init?.method ?? "GET"} ${path}`).toBe(expectedStatus)
      return await response.json() as T
    }
    const readRef = (ref: string) => json<RefReceipt>(`/api/hub/v1/repos/${slug}/refs/${encodeURIComponent(ref)}`, 200)
    const readTree = async (commitId: string) =>
      (await json<{ entries: ReadonlyArray<TreeEntry> }>(`/api/hub/v1/repos/${slug}/commits/${commitId}/tree.json`, 200)).entries

    const provisioned = await json<{ id: string }>("/api/hub/v1/repos", 201, {
      method: "POST", body: JSON.stringify({ org, name: repo, visibility: "public" }),
    })
    expect(provisioned.id).toBe(slug)
    const mainBeforeRef = await readRef("main")
    const mainBeforeTree = await readTree(mainBeforeRef.commitId)
    expect(mainBeforeTree).toEqual([])

    const { sandbox: main } = await Effect.runPromise(client.openSandbox({ kind: "repo", org, repo }))
    expect(main.isMain).toBe(true)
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
    expect(mount.ref).not.toBe("main")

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
    const storedBlob = await localFetch(`${server.url}/api/hub/v1/blobs/${blob.sha256}`, {
      headers: { authorization: `Bearer ${token}` },
    })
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

    const mainImmediatelyBeforeMerge = await readRef("main")
    expect(mainImmediatelyBeforeMerge.commitId).toBe(mainBeforeRef.commitId)
    expect(await readTree(mainImmediatelyBeforeMerge.commitId)).toEqual(mainBeforeTree)

    // Maintainer handler exercised only inside this disposable fixture repository.
    const merged = await json<{ changeset: Changeset; mainSandbox: Sandbox }>(
      `/api/changesets/${encodeURIComponent(changeset.id)}/merge`, 200, { method: "POST" },
    )
    expect(merged.changeset.status).toBe("merged")
    expect(merged.mainSandbox.id).toBe(main.id)
    expect(merged.mainSandbox.headCommit?.sha).toBe(committed.commitId)
    const observedChangesets = await Effect.runPromise(client.listChangesets(org, repo))
    expect(observedChangesets.find((entry) => entry.id === changeset.id)?.status).toBe("merged")

    // Independent storage reads use the same HTTP client path, never app metadata.
    const mainAfterRef = await readRef("main")
    const mainAfterTree = await readTree(mainAfterRef.commitId)
    expect(await readTree(forkRef.commitId)).toEqual(forkTree)
    receipt = {
      file: { ...file, sha256: expectedSha },
      mainBefore: { ...mainBeforeRef, tree: mainBeforeTree },
      fork: { ...forkRef, tree: forkTree },
      application: { changesetId: changeset.id, status: merged.changeset.status, mainHead: merged.mainSandbox.headCommit!.sha },
      mainAfter: { ...mainAfterRef, tree: mainAfterTree },
    }
    console.info("CHANGESET_STORAGE_RECEIPT", JSON.stringify(receipt))
    const artifact = process.env["SMITHERS_CHANGESET_RECEIPT_PATH"]
    if (artifact) await writeFile(artifact, `${JSON.stringify(receipt, null, 2)}\n`)
  })

  // TEST-5: only this semantic assertion is expected to fail. The ordinary case
  // above must pass every setup, commit, merge and independent-read receipt.
  // A real fix makes this test unexpectedly pass, requiring removal of .fails.
  it.fails("lands the committed fork file on the actual CitC main tree (known broken)", ({ skip }) => {
    // Filtering out or failing the ordinary setup cannot become an expected
    // TypeError and masquerade as reproduction of the storage-content bug.
    if (!receipt) return skip("The required ordinary setup case did not produce a receipt")
    expect(receipt.mainAfter.tree).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: receipt.file.path, sha256: receipt.file.sha256, kind: "file", mode: 0o100644 }),
    ]))
  })
})
