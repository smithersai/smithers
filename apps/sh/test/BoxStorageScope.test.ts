import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import type { Sandbox, User } from "../src/protocol/Schemas.ts"
import { BoxStorageIdentity, delegateStorageRequest, executionFromProps, executionProps, storageBoundaryDecision, storageBoundaryKey } from "../worker/BoxStorageScope.ts"
import { deriveCitcHubSecret } from "../worker/CitcBridge.ts"
import { emptyLease } from "../worker/DriverLease.ts"
import { SandboxSessionCoordinator } from "../worker/SandboxObject.ts"
import { Hub, HubLive, MetadataStoreMemory, ObjectStoreMemory, handleHubRequest, signAuthToken, verifyAuthToken } from "../worker/citc/index.ts"

const secret = "local-scope-test-only-secret-32bytes"
const binding = { sandboxId: "fixture-box", actor: "storage-owner", repoIds: ["demo/approved"] }
const sandbox: Sandbox = {
  id: binding.sandboxId, kind: "repo", repo: { org: "demo", repo: "approved", defaultBranch: "main" },
  branch: "main", isMain: true, parentSandboxId: null, ownerId: "hub", ownerLogin: "legacy-viewer",
  status: "ready", headCommit: null, commits: [], lease: emptyLease(), createdAt: 0, updatedAt: 0,
}
const layer = HubLive.pipe(Layer.provide(Layer.mergeAll(MetadataStoreMemory, ObjectStoreMemory())))

describe("container storage identity and delegation", () => {
  it("keeps two viewers read-only and storage identity fixed before and after a driver attaches", () => {
    const identity = new BoxStorageIdentity()
    const executed: string[] = []
    const coordinator = new SandboxSessionCoordinator({
      write: () => executed.push(identity.binding!.actor), resize: () => {},
      replay: () => ({ data: "$ ", cols: 80, rows: 24 }),
    })
    const attach = (id: string, role: User["role"]) => {
      const user: User = { id, login: id, role, avatarUrl: "" }
      expect(identity.bind(sandbox, binding)).toBe(true)
      coordinator.attach(id, {
        user, principal: { type: "human", id, label: id },
        socket: { send: () => {}, close: () => {} },
      }, sandbox)
    }
    attach("viewer-one", "user")
    attach("driver", "maintainer")
    attach("viewer-two", "user")
    coordinator.handleClientMessage("viewer-one", { type: "input", data: "status\r" })
    coordinator.handleClientMessage("viewer-two", { type: "claim_driver" })
    coordinator.handleClientMessage("viewer-two", { type: "input", data: "status\r" })
    expect(executed).toEqual([])
    coordinator.handleClientMessage("driver", { type: "input", data: "status\r" })
    expect(executed).toEqual(["storage-owner"])
    expect(coordinator.lease.driver?.id).toBe("driver")
    coordinator.detach("viewer-two")
    coordinator.detach("viewer-one")
    expect(identity.binding).toEqual(binding)
    expect(identity.bind(sandbox, { ...binding, actor: "viewer-two" })).toBe(false)
    expect(identity.bind({ ...sandbox, id: "different-box" }, { ...binding, sandboxId: "different-box" })).toBe(false)
  })

  it("uses only trusted service props and a short sandbox delegation, ignoring caller identity", () => {
    expect(executionFromProps(executionProps(binding))).toEqual(binding)
    expect(executionFromProps({})).toBeUndefined()
    const request = new Request("http://storage/v1/sandboxes/fixture-box", {
      headers: { authorization: "Bearer unrelated", cookie: "unrelated=session", "x-smithers-actor": "viewer" },
    })
    const delegated = delegateStorageRequest(request, binding, secret, 1000)!
    expect(delegated.headers.get("cookie")).toBeNull()
    expect(delegated.headers.get("x-smithers-actor")).toBeNull()
    const token = delegated.headers.get("authorization")!.slice("Bearer ".length)
    expect(verifyAuthToken(deriveCitcHubSecret(secret), token, 1000)).toEqual({
      ok: true, payload: { actor: "storage-owner", sandbox: "fixture-box", repos: ["demo/approved"], iatMs: 1000, expMs: 61000 },
    })
    expect(verifyAuthToken(deriveCitcHubSecret(secret), token, 61001).ok).toBe(false)
    expect(delegateStorageRequest(new Request("http://storage/api/hub/token"), binding, secret)).toBeUndefined()
    expect(() => signAuthToken(secret, { actor: "owner", sandbox: "box", repos: [], iatMs: 0, expMs: 61000 })).toThrow("Invalid sandbox delegation")
    // Independent generic token lifetimes and scopes remain unchanged.
    const generic = signAuthToken(secret, { actor: "owner", iatMs: 0, expMs: 86400000 })
    expect(verifyAuthToken(secret, generic, 1000).ok).toBe(true)
  })

  it("refuses running legacy sessions without stopping them or rewriting their boundary", () => {
    expect(storageBoundaryDecision(undefined, true, binding)).toBe("migration-required")
    expect(storageBoundaryDecision("old-boundary", true, binding)).toBe("migration-required")
    expect(storageBoundaryDecision(undefined, false, binding)).toBe("initialize")
    expect(storageBoundaryDecision(storageBoundaryKey(binding), true, binding)).toBe("ready")
    expect(storageBoundaryDecision(storageBoundaryKey(binding), true, { ...binding, actor: "changed-owner" })).toBe("migration-required")
  })

  it("supports sfs blob/overlay operations only within the bound sandbox and pinned mount", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const hub = yield* Hub
      yield* hub.createRepo({ actor: binding.actor, org: "demo", name: "approved", visibility: "public" })
      const sha = yield* hub.putBlob(binding.actor, new TextEncoder().encode("mounted content"))
      const initial = yield* hub.commit({ actor: binding.actor, repoId: "demo/approved", targetRef: "main", message: "fixture",
        delta: [{ path: "public.txt", op: "put", sha256: sha, mode: 0o100644 }] })
      yield* hub.createSandbox({ actor: binding.actor, sandboxId: binding.sandboxId, mounts: [{ repoId: "demo/approved" }] })
      yield* hub.createSandbox({ actor: binding.actor, sandboxId: "other-box", mounts: [{ repoId: "demo/approved" }] })
      const privateSha = yield* hub.putBlob(binding.actor, new TextEncoder().encode("unrelated private overlay"))
      yield* hub.saveOverlay({ actor: binding.actor, sandboxId: "other-box", overlay: [
        { repoId: "demo/approved", path: "private.txt", op: "put", sha256: privateSha },
      ] })
      const call = (path: string, init?: RequestInit) => {
        const delegated = delegateStorageRequest(new Request(`http://storage/v1/${path}`, init), binding, secret)!
        return handleHubRequest(delegated, { authSecret: deriveCitcHubSecret(secret) })
      }
      expect((yield* call(`blobs/${sha}`)).status).toBe(200)
      expect((yield* call(`blobs/${privateSha}`)).status).toBe(403)
      const scopedSandbox = yield* call(`sandboxes/${binding.sandboxId}`)
      expect(yield* Effect.promise(() => scopedSandbox.json())).toMatchObject({ owner: "sandbox", allowedActors: [], callerActor: "sandbox" })
      expect((yield* call("sandboxes/other-box")).status).toBe(403)
      expect((yield* call("sandboxes", { method: "POST", body: "{}" })).status).toBe(403)
      expect((yield* call("repos/demo/approved/commits", { method: "POST", body: "{}" })).status).toBe(403)
      const uploaded = yield* call("blobs/auto", { method: "PUT", body: "own overlay content" })
      expect(uploaded.status).toBe(201)
      const own = yield* Effect.promise(() => uploaded.json() as Promise<{ sha256: string }>)
      expect((yield* call(`blobs/${own.sha256}`)).status).toBe(200)
      const save = (blob: string) => call(`sandboxes/${binding.sandboxId}/overlay`, { method: "PUT", body: JSON.stringify({
        overlay: [{ repoId: "demo/approved", path: "own.txt", op: "put", sha256: blob }],
      }) })
      expect((yield* save(own.sha256)).status).toBe(200)
      expect((yield* save(privateSha)).status).toBe(403)
      const next = yield* hub.commit({ actor: binding.actor, repoId: "demo/approved", targetRef: "main", message: "later fixture",
        delta: [{ path: "next.txt", op: "put", sha256: sha, mode: 0o100644 }] })
      expect((yield* call(`repos/demo/approved/commits/${initial.commitId}/tree.sfs1`)).status).toBe(200)
      expect((yield* call(`repos/demo/approved/commits/${next.commitId}/tree.sfs1`)).status).toBe(403)
      const ref = yield* call("repos/demo/approved/refs/main")
      expect(yield* Effect.promise(() => ref.json())).toMatchObject({ commitId: initial.commitId })
      // The SDK owner's ordinary, unscoped access still works independently.
      expect(new TextDecoder().decode(yield* hub.getBlob(binding.actor, privateSha))).toBe("unrelated private overlay")
    }).pipe(Effect.provide(layer)))
  })
})
