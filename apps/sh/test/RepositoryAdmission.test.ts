import { Effect, Layer, Result } from "effect"
import { describe, expect, it } from "vitest"
import type { User } from "../src/protocol/Schemas.ts"
import { admittedCitcHub } from "../worker/CitcAdmission.ts"
import { ensureCitcSandbox, forkCitcSandbox, handleCitcHubHttp, mintCitcToken, prepareCitcRepository } from "../worker/CitcBridge.ts"
import { Hub, HubLive, MetadataStore, MetadataStoreMemory, ObjectStoreMemory } from "../worker/citc/index.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { resolveSandboxExecution } from "../worker/SandboxExecution.ts"
import { HubStorageError } from "../worker/citc/Errors.ts"
import { handleRequest } from "../worker/Router.ts"
import { signUserToken } from "../worker/Auth.ts"
import { handleCodeModeMcp } from "../worker/CodeModeMcp.ts"
import { HubTransportError } from "../src/protocol/Errors.ts"

const person: User = { id: "alice", login: "alice", avatarUrl: "", role: "user" }
const maintainer: User = { ...person, id: "will", login: "will", role: "maintainer" }
const publicAdmission = repositoryAdmission("SmithersAI/Smithers", new Set(["alice"]))
const storageLayer = HubLive.pipe(Layer.provideMerge(Layer.mergeAll(MetadataStoreMemory, ObjectStoreMemory())))

describe("public repository hosting admission", () => {
  it("uses exact normalized owner/repo entries and rejects wildcards, paths, URLs and malformed slugs", () => {
    const admission = repositoryAdmission(" SmithersAI/Smithers, *, smithersai/*, https://github.com/a/b, a/b/c, /repo, owner/../, , one/valid ")
    expect(admission.isApproved("SMITHERSAI", "Smithers")).toBe(true)
    expect(admission.isApproved("one", "valid")).toBe(true)
    for (const [org, repo] of [["smithersai", "smithers-extra"], ["smithersai-extra", "smithers"], ["smithersai", "other"], ["owner", ".."], ["smithersai", "smithers/extra"], ["", "repo"]]) {
      expect(admission.isApproved(org!, repo!)).toBe(false)
    }
    expect(repositoryAdmission().isApproved("smithersai", "smithers")).toBe(false)
  })

  it.each([person, maintainer])("denies new repository hosting for $role without touching storage; scratch remains available", async (user) => {
    const store = makeMemoryHubStore()
    const hub = new HubCore({ store })
    const result = await Effect.runPromise(Effect.result(hub.openSandbox(user, { kind: "repo", org: "smithersai", repo: "smithers" })))
    expect(Result.isFailure(result) && result.failure).toMatchObject({ code: "repository_not_added" })
    expect(await Effect.runPromise(store.listSandboxes())).toEqual([])
    expect((await Effect.runPromise(hub.openSandbox(user, { kind: "empty" }))).kind).toBe("empty")
  })

  it("never derives approval from existing sandbox records, and blocks reuse, direct access and forks after removal", async () => {
    const store = makeMemoryHubStore()
    const approved = new HubCore({ store, admission: publicAdmission })
    const source = await Effect.runPromise(approved.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" }))
    const closed = new HubCore({ store })
    const operations: ReadonlyArray<Effect.Effect<unknown, unknown>> = [closed.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" }), closed.getSandbox(source.id), closed.forkSandbox(person, { sourceSandboxId: source.id }), closed.listChangesets("smithersai", "smithers")]
    for (const operation of operations) {
      const result = await Effect.runPromise(Effect.result(operation))
      expect(Result.isFailure(result) && result.failure).toMatchObject({ code: "repository_not_added" })
    }
    expect(await Effect.runPromise(closed.listSandboxes(person))).toEqual([])
    expect(await Effect.runPromise(store.listSandboxes())).toHaveLength(1)
  })

  it("exposes only configured public approval without sign-in, and returns a structured refusal on open", async () => {
    const hub = new HubCore({ store: makeMemoryHubStore(), admission: publicAdmission })
    const deps = {
      hub,
      auth: { sessionSecret: "admission-test", maintainerLogins: new Set<string>(), allowDevLogin: false },
      terminal: { exec: () => Effect.die("Unexpected terminal access"), screen: () => Effect.die("Unexpected terminal access"), send: () => Effect.die("Unexpected terminal access") },
      ws: { upgrade: () => Effect.die("Unexpected socket access") },
    }
    for (const [slug, approved] of [["SMITHERSAI/SMITHERS", true], ["smithersai/unknown", false], ["private/unknown", false], ["smithersai/smithers%2Fextra", false], ["%zz/repo", false]] as const) {
      const response = await Effect.runPromise(handleRequest(new Request(`https://smithers.sh/api/repos/${slug}/admission`), deps))
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      expect(await response.json()).toEqual({ approved })
    }
    expect(await Effect.runPromise(hub.listSandboxes(person))).toEqual([])
    const token = await Effect.runPromise(signUserToken(person, deps.auth.sessionSecret))
    const refused = await Effect.runPromise(handleRequest(new Request("https://smithers.sh/api/sandboxes/open", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "repo", org: "unknown", repo: "repository" }),
    }), deps))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: "ForbiddenError", code: "repository_not_added" })
  })

  it("keeps independent drive permissions after approval", async () => {
    const hub = new HubCore({ store: makeMemoryHubStore(), admission: publicAdmission })
    const main = await Effect.runPromise(hub.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" }))
    const result = await Effect.runPromise(Effect.result(hub.recordCommit(person, main.id, { sha: "a", message: "change", author: "alice", branch: "main" })))
    expect(Result.isFailure(result) && result.failure).toMatchObject({ code: "main_maintainer_only" })
  })

  it("enforces admission for authenticated low-level create and mounts while leaving the independent SDK and private ACLs intact", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      const wrapped = admittedCitcHub(raw, publicAdmission)
      // Existing private storage remains private and never grants application hosting approval.
      yield* raw.createRepo({ actor: "alice", org: "private", name: "legacy", visibility: "private" })
      expect((yield* raw.listRepos("bob"))).toEqual([])
      const rejected = yield* Effect.result(wrapped.createRepo({ actor: "alice", org: "unknown", name: "repo" }))
      expect(Result.isFailure(rejected) && rejected.failure).toMatchObject({ message: "repository_not_added" })
      const privateRejected = yield* Effect.result(wrapped.createRepo({ actor: "alice", org: "smithersai", name: "smithers", visibility: "private" }))
      expect(Result.isFailure(privateRejected)).toBe(true)
      const publicRepo = yield* wrapped.createRepo({ actor: "alice", org: "smithersai", name: "smithers", visibility: "public" })
      expect(publicRepo.id).toBe("smithersai/smithers")
      const mountRejected = yield* Effect.result(wrapped.createSandbox({ actor: "alice", mounts: [{ repoId: "private/legacy" }] }))
      expect(Result.isFailure(mountRejected)).toBe(true)
      const sandbox = yield* wrapped.createSandbox({ actor: "alice", mounts: [{ repoId: "smithersai/smithers" }] })
      const revoked = admittedCitcHub(raw, repositoryAdmission())
      expect(Result.isFailure(yield* Effect.result(revoked.forkSandbox({ actor: "alice", sourceSandboxId: sandbox.sandboxId })))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(revoked.saveOverlay({ actor: "alice", sandboxId: sandbox.sandboxId, overlay: [] })))).toBe(true)
      // Application HTTP authentication still runs before its policy-decorated storage service.
      const unauthenticated = yield* handleCitcHubHttp(new Request("https://smithers.sh/v1/repos", { method: "POST", body: JSON.stringify({ org: "unknown", name: "repo" }) }), { sessionSecret: "test", storageBackend: "memory" })
      expect(unauthenticated.status).toBe(401)
      const token = mintCitcToken("test", "alice")
      const denied = yield* handleCitcHubHttp(new Request("https://smithers.sh/v1/repos", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ org: "unknown", name: "repo" }) }), { sessionSecret: "test", storageBackend: "memory", admission: publicAdmission })
      expect(denied.status).toBe(403)
      expect(yield* Effect.promise(() => denied.json())).toMatchObject({ error: "repository_not_added" })
    }).pipe(Effect.provide(storageLayer)))
  })

  it("refuses direct bridge initialization when a caller supplies a sandbox record without approval", async () => {
    const hub = new HubCore({ store: makeMemoryHubStore(), admission: publicAdmission })
    const sandbox = await Effect.runPromise(hub.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" }))
    const result = await Effect.runPromise(Effect.result(ensureCitcSandbox("alice", sandbox).pipe(Effect.provide(storageLayer))))
    expect(Result.isFailure(result) && result.failure).toMatchObject({ code: "repository_not_added" })
  })

  it("never grants first visitors a role or successful open before an operator explicitly provisions storage", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      const store = makeMemoryHubStore()
      const hub = new HubCore({ store, admission: publicAdmission,
        prepareRepository: (user, org, repo) => prepareCitcRepository(user.login, org, repo, publicAdmission).pipe(Effect.provideService(Hub, raw)),
      })
      // Even the configured operator's open is read-only; only an explicit provision operation creates source.
      const missing = yield* Effect.result(hub.openSandbox(person, { kind: "repo", org: "SMITHERSAI", repo: "Smithers.git" }))
      expect(Result.isFailure(missing) && missing.failure).toMatchObject({ code: "repository_not_added" })
      expect(yield* store.listSandboxes()).toEqual([])
      expect(yield* raw.listRepos("alice")).toEqual([])
      const mcp = yield* handleCodeModeMcp(hub, {
        exec: () => Effect.die("Unexpected execution"), screen: () => Effect.die("Unexpected terminal"), send: () => Effect.die("Unexpected terminal"),
      }, person, { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "smithers_execute", arguments: { code: 'return await smithers.sandboxes.open({kind:"repo",org:"smithersai",repo:"smithers"});' },
      } })
      expect(mcp.result).toMatchObject({ isError: true })
      expect(yield* raw.listRepos("alice")).toEqual([])
      expect(yield* store.listSandboxes()).toEqual([])
      const publicOnly = admittedCitcHub(raw, repositoryAdmission("smithersai/smithers"))
      expect(Result.isFailure(yield* Effect.result(publicOnly.createRepo({ actor: "alice", org: "smithersai", name: "smithers" })))).toBe(true)
      yield* admittedCitcHub(raw, publicAdmission).createRepo({ actor: "alice", org: "smithersai", name: "smithers", visibility: "public" })
      const visitor = { ...person, id: "bob", login: "bob" }
      const opened = yield* hub.openSandbox(visitor, { kind: "repo", org: "SMITHERSAI", repo: "Smithers.git" })
      expect(opened.repo).toMatchObject({ org: "smithersai", repo: "smithers" })
      expect(yield* raw.getRole("bob", "smithersai/smithers")).toBe("viewer")
      expect(yield* raw.getRole("alice", "smithersai/smithers")).toBe("maintainer")
    }).pipe(Effect.provide(storageLayer)))
  })

  it("projects public main committed state without transferring ownership or inheriting private overlays", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      yield* raw.createRepo({ actor: "alice", org: "smithersai", name: "smithers", visibility: "public" })
      yield* raw.createSandbox({ actor: "alice", sandboxId: "main-smithersai-smithers", mounts: [{ repoId: "smithersai/smithers" }] })
      const core = new HubCore({ store: makeMemoryHubStore(), admission: publicAdmission })
      const main = yield* core.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" })
      yield* ensureCitcSandbox("alice", main, publicAdmission)
      yield* ensureCitcSandbox("bob", main, publicAdmission)
      const effective = yield* admittedCitcHub(raw, publicAdmission).getSandbox("alice", main.id)
      expect(effective.mounts[0]?.writable).toBe(false)
      expect((yield* raw.getSandbox("alice", main.id)).mounts[0]?.writable).toBe(true)

      const backing = yield* raw.getSandbox("alice", main.id)
      expect(backing.owner).toBe("alice")
      expect(Result.isFailure(yield* Effect.result(raw.getSandbox("bob", main.id)))).toBe(true)
      const visitor = { ...person, id: "bob", login: "bob" }
      const fork = yield* core.forkSandbox(visitor, { sourceSandboxId: main.id })
      yield* forkCitcSandbox("bob", main.id, fork, publicAdmission)
      expect((yield* raw.getSandbox("bob", fork.id)).owner).toBe("bob")
      const sha = yield* raw.putBlob("alice", new TextEncoder().encode("unpublished draft"))
      yield* raw.saveOverlay({ actor: "alice", sandboxId: main.id, overlay: [{ repoId: "smithersai/smithers", path: "draft.txt", op: "put", mode: 0o100644, sha256: sha }] })
      yield* ensureCitcSandbox("bob", main, publicAdmission)
      const child = yield* core.forkSandbox(visitor, { sourceSandboxId: main.id })
      yield* forkCitcSandbox("bob", main.id, child, publicAdmission)
      expect((yield* raw.getSandbox("bob", child.id)).overlay).toEqual([])
      expect((yield* raw.getSandbox("alice", main.id)).overlay).toHaveLength(1)
    }).pipe(Effect.provide(storageLayer)))
  })

  it("revokes identity, content and replacement-mount access without breaking the independent source ACL", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      yield* raw.createRepo({ actor: "alice", org: "smithersai", name: "smithers", visibility: "public" })
      const sha = yield* raw.putBlob("alice", new TextEncoder().encode("committed source"))
      const commit = yield* raw.commit({ actor: "alice", repoId: "smithersai/smithers", targetRef: "main", message: "source", delta: [{ path: "source.txt", op: "put", mode: 0o100644, sha256: sha }] })
      const sandbox = yield* raw.createSandbox({ actor: "alice", mounts: [{ repoId: "smithersai/smithers" }] })
      const revoked = admittedCitcHub(raw, repositoryAdmission())
      expect(yield* revoked.listRepos("alice")).toEqual([])
      const operations: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
        revoked.resolveRef("alice", "smithersai/smithers", "main"),
        revoked.getTree("alice", "smithersai/smithers", commit.commitId),
        revoked.getBlob("alice", sha), revoked.getBlobsBatch("alice", [sha]),
        revoked.getSandbox("alice", sandbox.sandboxId),
        revoked.saveOverlay({ actor: "alice", sandboxId: sandbox.sandboxId, mounts: [], overlay: [] }),
      ]
      for (const operation of operations) expect(Result.isFailure(yield* Effect.result(operation))).toBe(true)
      expect(yield* raw.getRole("alice", "smithersai/smithers")).toBe("maintainer")
      expect(new TextDecoder().decode(yield* raw.getBlob("alice", sha))).toBe("committed source")
    }).pipe(Effect.provide(storageLayer)))
  })

  it("forks legacy public main's exact pinned commit after its ref moves, without inferring ownership or inheriting draft data", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const legacyAdmission = repositoryAdmission("smithersai/smithers", new Set(["original-operator"]))
      const raw = yield* Hub
      yield* raw.createRepo({ actor: "original-operator", org: "smithersai", name: "smithers", visibility: "public" })
      const pinned = yield* raw.createSandbox({ actor: "original-operator", sandboxId: "main-smithersai-smithers", mounts: [{ repoId: "smithersai/smithers" }] })
      const sha = yield* raw.putBlob("original-operator", new TextEncoder().encode("later README"))
      yield* raw.commit({ actor: "original-operator", repoId: "smithersai/smithers", targetRef: "main", message: "moved main", delta: [{ path: "README.md", op: "put", mode: 0o100644, sha256: sha }] })
      const draft = yield* raw.putBlob("original-operator", new TextEncoder().encode("private draft"))
      yield* raw.saveOverlay({ actor: "original-operator", sandboxId: pinned.sandboxId, overlay: [{ repoId: "smithersai/smithers", path: "private.txt", op: "put", mode: 0o100644, sha256: draft }] })
      const store = makeMemoryHubStore()
      const core = new HubCore({ store, admission: legacyAdmission,
        prepareFork: (user, source, fork) => forkCitcSandbox(user.login, source.id, fork, legacyAdmission).pipe(Effect.provideService(Hub, raw)),
      })
      const main = yield* core.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" })
      const legacy = { ...main, ownerId: "hub", ownerLogin: "smithersai" }
      yield* store.saveSandbox(legacy)
      yield* ensureCitcSandbox("bob", legacy, legacyAdmission)
      const visitor = { ...person, id: "bob", login: "bob" }
      const fork = yield* core.forkSandbox(visitor, { sourceSandboxId: main.id })
      const child = yield* raw.getSandbox("bob", fork.id)
      expect(child.mounts[0]!.baseCommitId).toBe(pinned.mounts[0]!.baseCommitId)
      expect(child.overlay).toEqual([])
      expect(child.owner).toBe("bob")
      expect(child.mounts[0]!.writable).toBe(true)
      expect(yield* raw.getTree("bob", "smithersai/smithers", child.mounts[0]!.baseCommitId)).toEqual([])
      expect((yield* raw.getSandbox("original-operator", pinned.sandboxId)).overlay).toHaveLength(1)
      expect(Result.isFailure(yield* Effect.result(raw.getSandbox("bob", pinned.sandboxId)))).toBe(true)
    }).pipe(Effect.provide(storageLayer)))
  })

  it("protects reserved main IDs and performs no app sandbox/quota write when the public projection is ambiguous", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      yield* admittedCitcHub(raw, publicAdmission).createRepo({ actor: "alice", org: "smithersai", name: "smithers" })
      expect(Result.isFailure(yield* Effect.result(admittedCitcHub(raw, publicAdmission).createSandbox({ actor: "bob", sandboxId: "main-rogue-id" })))).toBe(true)
      // An unmatched legacy source cannot be inferred from a deterministic name alone.
      const store = makeMemoryHubStore()
      const core = new HubCore({ store, admission: publicAdmission,
        prepareFork: (user, _source, fork) => forkCitcSandbox(user.login, "main-wrong-repo", fork, publicAdmission).pipe(Effect.provideService(Hub, raw)),
      })
      const main = yield* core.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" })
      const result = yield* Effect.result(core.forkSandbox(person, { sourceSandboxId: main.id }))
      expect(Result.isFailure(result)).toBe(true)
      expect(yield* store.listSandboxes()).toHaveLength(1)
      expect((yield* core.quotaOf(person)).forksToday).toBe(0)
    }).pipe(Effect.provide(storageLayer)))
  })

  it("retries explicit provisioning after a partial storage failure and preserves the original owner on repeated adds", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      const failedStorage = { ...raw, createSandbox: () => Effect.fail(new HubStorageError({ operation: "fixture", message: "storage unavailable" })) }
      const failed = yield* Effect.result(admittedCitcHub(failedStorage, publicAdmission).createRepo({ actor: "alice", org: "SmithersAI", name: "Smithers.git" }))
      expect(Result.isFailure(failed)).toBe(true)
      const app = admittedCitcHub(raw, publicAdmission)
      yield* app.createRepo({ actor: "alice", org: "smithersai", name: "smithers" })
      yield* app.createRepo({ actor: "alice", org: "smithersai", name: "smithers" })
      expect((yield* raw.getSandbox("alice", "main-smithersai-smithers")).owner).toBe("alice")
      const outsider = admittedCitcHub(raw, repositoryAdmission("smithersai/smithers", new Set(["bob"])))
      expect(Result.isFailure(yield* Effect.result(outsider.createRepo({ actor: "bob", org: "smithersai", name: "smithers" })))).toBe(true)
      expect(yield* raw.getRole("bob", "smithersai/smithers")).toBe("viewer")
    }).pipe(Effect.provide(storageLayer)))
  })

  it("does not claim explicit provisioning succeeded when a conflicting reserved main has a different mount", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      yield* raw.createRepo({ actor: "alice", org: "smithersai", name: "smithers", visibility: "public" })
      yield* raw.createSandbox({ actor: "intruder", sandboxId: "main-smithersai-smithers" })
      const failed = yield* Effect.result(admittedCitcHub(raw, publicAdmission).createRepo({ actor: "alice", org: "smithersai", name: "smithers" }))
      expect(Result.isFailure(failed)).toBe(true)
      expect((yield* raw.getSandbox("intruder", "main-smithersai-smithers")).owner).toBe("intruder")
    }).pipe(Effect.provide(storageLayer)))
  })

  it("resolves server-only execution identity from the backing record instead of viewer or legacy organization names", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      yield* admittedCitcHub(raw, publicAdmission).createRepo({ actor: "alice", org: "smithersai", name: "smithers" })
      const core = new HubCore({ store: makeMemoryHubStore(), admission: publicAdmission })
      const main = yield* core.openSandbox({ ...person, id: "viewer", login: "viewer" }, { kind: "repo", org: "smithersai", repo: "smithers" })
      const legacy = { ...main, ownerLogin: "smithersai", ownerId: "hub" }
      expect(yield* resolveSandboxExecution(legacy, publicAdmission)).toEqual({ sandboxId: main.id, actor: "alice", repoIds: ["smithersai/smithers"] })
      expect(Result.isFailure(yield* Effect.result(resolveSandboxExecution(legacy, repositoryAdmission())))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(resolveSandboxExecution({ ...legacy, id: "missing" }, publicAdmission)))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(resolveSandboxExecution({ ...legacy, repo: null }, publicAdmission)))).toBe(true)
      const sha = yield* raw.putBlob("alice", new TextEncoder().encode("private legacy draft"))
      yield* raw.saveOverlay({ actor: "alice", sandboxId: main.id, overlay: [{ repoId: "smithersai/smithers", path: "private.txt", op: "put", mode: 0o100644, sha256: sha }] })
      expect(Result.isFailure(yield* Effect.result(resolveSandboxExecution(legacy, publicAdmission)))).toBe(true)
    }).pipe(Effect.provide(storageLayer)))
  })

  it("preserves a container's explicit legacy-session migration refusal through the public execution API", async () => {
    const hub = new HubCore({ store: makeMemoryHubStore() })
    const sandbox = await Effect.runPromise(hub.openSandbox(person, { kind: "empty" }))
    const secret = "execution-regression"
    const token = await Effect.runPromise(signUserToken(person, secret))
    const response = await Effect.runPromise(handleRequest(new Request(`https://smithers.sh/api/sandboxes/${sandbox.id}/exec`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ command: "pwd" }),
    }), {
      hub, auth: { sessionSecret: secret, maintainerLogins: new Set(), allowDevLogin: false },
      terminal: {
        exec: () => Effect.fail(new HubTransportError({ status: 409, code: "legacy_storage_session_requires_migration", message: "Legacy storage session needs migration before execution." })),
        screen: () => Effect.die("Unexpected terminal access"), send: () => Effect.die("Unexpected terminal access"),
      }, ws: { upgrade: () => Effect.die("Unexpected WebSocket") },
    }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: "legacy_storage_session_requires_migration", message: "Legacy storage session needs migration before execution." })
  })

  it("refuses legacy viewer-owned main on add, open, projection and execution without changing the backing", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      const metadata = yield* MetadataStore
      yield* raw.createRepo({ actor: "alice", org: "smithersai", name: "smithers", visibility: "public" })
      yield* raw.createSandbox({ actor: "viewer", sandboxId: "main-smithersai-smithers", mounts: [{ repoId: "smithersai/smithers" }] })
      const before = yield* metadata.get("sandbox", "main-smithersai-smithers")
      const app = admittedCitcHub(raw, publicAdmission)
      expect(Result.isFailure(yield* Effect.result(app.createRepo({ actor: "alice", org: "smithersai", name: "smithers" })))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(app.getPublicSandboxCommit("bob", "main-smithersai-smithers", "smithersai/smithers")))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(app.saveOverlay({ actor: "viewer", sandboxId: "main-smithersai-smithers", mounts: [], overlay: [] })))).toBe(true)
      const store = makeMemoryHubStore()
      const core = new HubCore({ store, admission: publicAdmission,
        prepareRepository: (user, org, repo) => prepareCitcRepository(user.login, org, repo, publicAdmission).pipe(Effect.provideService(Hub, raw)),
      })
      expect(Result.isFailure(yield* Effect.result(core.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" })))).toBe(true)
      expect(yield* store.listSandboxes()).toEqual([])
      expect(yield* metadata.get("sandbox", "main-smithersai-smithers")).toBe(before)
      expect((yield* raw.getSandbox("viewer", "main-smithersai-smithers")).owner).toBe("viewer")
    }).pipe(Effect.provide(storageLayer)))
  })

  it("rejects a trusted owner's mismatched main ref without requiring today's HEAD for valid pinned snapshots", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      const metadata = yield* MetadataStore
      yield* admittedCitcHub(raw, publicAdmission).createRepo({ actor: "alice", org: "smithersai", name: "smithers" })
      const source = yield* raw.getSandbox("alice", "main-smithersai-smithers")
      // Pinned snapshots get their own independently writable branch, not the shared default ref.
      const branch = yield* raw.createSandbox({ actor: "alice", mounts: [{ repoId: "smithersai/smithers", commitId: source.mounts[0]!.baseCommitId }] })
      yield* raw.saveOverlay({ actor: "alice", sandboxId: source.sandboxId, mounts: branch.mounts, overlay: [] })
      const before = yield* metadata.get("sandbox", source.sandboxId)
      const app = admittedCitcHub(raw, publicAdmission)
      expect(Result.isFailure(yield* Effect.result(app.createRepo({ actor: "alice", org: "smithersai", name: "smithers" })))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(app.getPublicSandboxCommit("bob", source.sandboxId, "smithersai/smithers")))).toBe(true)
      expect(yield* metadata.get("sandbox", source.sandboxId)).toBe(before)
    }).pipe(Effect.provide(storageLayer)))
  })

  it("never initializes another person's missing non-main backing on a visitor reattach", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const raw = yield* Hub
      const metadata = yield* MetadataStore
      yield* admittedCitcHub(raw, publicAdmission).createRepo({ actor: "alice", org: "smithersai", name: "smithers" })
      const core = new HubCore({ store: makeMemoryHubStore(), admission: publicAdmission })
      const main = yield* core.openSandbox(person, { kind: "repo", org: "smithersai", repo: "smithers" })
      const fork = yield* core.forkSandbox(person, { sourceSandboxId: main.id })
      expect(yield* metadata.get("sandbox", fork.id)).toBeUndefined()
      expect(Result.isFailure(yield* Effect.result(ensureCitcSandbox("bob", fork, publicAdmission)))).toBe(true)
      expect(yield* metadata.get("sandbox", fork.id)).toBeUndefined()
      yield* ensureCitcSandbox("alice", fork, publicAdmission)
      expect((yield* raw.getSandbox("alice", fork.id)).owner).toBe("alice")
      expect(Result.isFailure(yield* Effect.result(ensureCitcSandbox("bob", fork, publicAdmission)))).toBe(true)
      expect((yield* raw.getSandbox("alice", fork.id)).owner).toBe("alice")
    }).pipe(Effect.provide(storageLayer)))
  })
})
