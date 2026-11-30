import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Deferred, Effect, Layer, ManagedRuntime, Result } from "effect"
import { describe, expect, it } from "vitest"
import type { Sandbox, User } from "../src/protocol/Schemas.ts"
import { signUserToken } from "../worker/Auth.ts"
import { handleRequest } from "../worker/Router.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { changesetStorageCallbacks, forkCitcSandbox, prepareCitcRepository } from "../worker/CitcBridge.ts"
import { admittedCitcHub } from "../worker/CitcAdmission.ts"
import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { Hub, HubLive, MetadataStoreMemory, ObjectStoreMemory } from "../worker/citc/index.ts"
import { makeNodeChangesetOperations } from "../src/server/NodeChangesetFlowHost.vibe"
import { ForbiddenError, HubTransportError } from "../src/protocol/Errors.ts"

const alice: User = { id: "fixture:alice", login: "alice", avatarUrl: "", role: "maintainer" }
const bob: User = { id: "fixture:bob", login: "bob", avatarUrl: "", role: "maintainer" }
const admission = repositoryAdmission("demo/repo", new Set(["alice"]))
const run = Effect.runPromise

const fixture = async (body: (value: Awaited<ReturnType<typeof createFixture>>) => Promise<void>) => {
  const value = await createFixture()
  try { await body(value) } finally { await value.close() }
}
const createFixture = async () => {
  const directory = await mkdtemp(join(tmpdir(), "sh-app-changeset-"))
  const runtime = ManagedRuntime.make(HubLive.pipe(Layer.provide(Layer.mergeAll(MetadataStoreMemory, ObjectStoreMemory()))))
  const raw = await runtime.runPromise(Hub)
  await run(admittedCitcHub(raw, admission).createRepo({ actor: "alice", org: "demo", name: "repo", visibility: "public" }))
  const callbacks = await runtime.runPromise(changesetStorageCallbacks(admission))
  let capturePause: { entered: Deferred.Deferred<void>; release: Deferred.Deferred<void> } | undefined
  let failRead = false
  let blockedFork: string | undefined
  const projectionCalls: string[] = []
  const storage = { ...callbacks, readFork: (sandbox: Sandbox) => {
      projectionCalls.push(sandbox.id)
      return sandbox.id === blockedFork ? Effect.fail(new ForbiddenError({ code: "storage_permission_required", message: "Storage permission denied." })) : callbacks.readFork(sandbox)
    }, readMain: (...args: Parameters<typeof callbacks.readMain>) => failRead
    ? Effect.fail(new HubTransportError({ status: 503, message: "Injected storage read failure." })) : callbacks.readMain(...args) }
  const store = makeMemoryHubStore()
  // Use the actual storage service; no substituted source or landing implementation.
  const core = new HubCore({ store, admission, changesetStorage: storage,
    prepareRepository: (user, org, repo) => Effect.promise(() => runtime.runPromise(prepareCitcRepository(user.login, org, repo, admission))),
    prepareFork: (user, source, fork) => Effect.promise(() => runtime.runPromise(forkCitcSandbox(user.login, source.id, fork, admission))),
  })
  core.setChangesetOperations(await run(makeNodeChangesetOperations("fixture-host", join(directory, "flows.sqlite"), store.journal,
    { ...callbacks, capture: input => callbacks.capture(input).pipe(Effect.tap(() => Effect.gen(function* () {
      const pause = capturePause
      if (pause) { yield* Deferred.succeed(pause.entered, undefined); yield* Deferred.await(pause.release); capturePause = undefined }
    }))), finalize: (input, receipt) => core.finalizeChangesetMerge(input, receipt) })))
  const main = (await run(core.openSandbox(alice, { kind: "repo", org: "demo", repo: "repo" })))
  const commit = async (sandbox: Sandbox, path: string, text: string) => {
    const mount = (await run(raw.getSandbox("alice", sandbox.id))).mounts[0]!
    const head = await run(raw.resolveRef("alice", mount.repoId, mount.ref))
    const sha256 = await run(raw.putBlob("alice", new TextEncoder().encode(text)))
    const committed = await run(raw.commit({ actor: "alice", repoId: mount.repoId, targetRef: mount.ref,
      baseCommitId: head.commitId, expectedHeadCommitId: head.commitId, message: path,
      delta: [{ path, op: "put", sha256, mode: 0o100644 }],
    }))
    await run(core.recordCommit(alice, sandbox.id, { sha: committed.commitId, message: path, author: "alice", branch: sandbox.branch }))
    return committed
  }
  const tree = async () => {
    const main = await run(raw.resolveRef("alice", "demo/repo", "main"))
    return { main, entries: await run(raw.getTree("alice", "demo/repo", main.commitId)) }
  }
  return { core, store, raw, main, commit, tree, pauseCapture: async () => {
    const entered = await run(Deferred.make<void>())
    const release = await run(Deferred.make<void>())
    capturePause = { entered, release }
    return { entered: () => run(Deferred.await(entered)), release: () => run(Deferred.succeed(release, undefined)) }
  }, projectionCalls, blockFork: (id: string | undefined) => { blockedFork = id }, failRead: (value: boolean) => { failRead = value }, close: async () => { await runtime.dispose(); await rm(directory, { recursive: true, force: true }) } }
}

describe("verified app changesets over real storage and durable flows", () => {
  it("lands parent and child files in order, retains immutable inference on request replay and rejects stale app saves", async () => fixture(async ({ core, store, main, commit, tree }) => {
    const parentFork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id, branch: "parent" }))
    await commit(parentFork, "parent.txt", "parent\n")
    const parent = await run(core.createChangeset(alice, { sandboxId: parentFork.id, title: "Parent", requestId: "parent" }))
    const childFork = await run(core.forkSandbox(alice, { sourceSandboxId: parentFork.id, branch: "child" }))
    await commit(childFork, "child.txt", "child\n")
    const request = { sandboxId: childFork.id, title: "Child", requestId: "child" }
    const child = await run(core.createChangeset(alice, request))
    expect(child.storageSnapshot?.parentSnapshotId).toBe(parent.storageSnapshot?.snapshotId)
    expect(Result.isFailure(await run(Effect.result(core.mergeChangeset(alice, child.id, "person"))))).toBe(true)
    await run(core.mergeChangeset(alice, parent.id, "person"))
    expect((await run(core.createChangeset(alice, request))).id).toBe(child.id)
    const merged = await run(core.mergeChangeset(alice, child.id, "person"))
    expect((await tree()).entries.map((entry) => entry.path)).toEqual(["child.txt", "parent.txt"])
    expect(merged.mainSandbox.storageHeadCommitId).toBe((await tree()).main.commitId)
    // A late initial open built this empty candidate before either landing.
    const lateOpen = await run(store.insertSandboxIfAbsent(main))
    expect(lateOpen.headCommit).toEqual(merged.mainSandbox.headCommit)
    expect(lateOpen.storageHeadCommitId).toBe(merged.mainSandbox.storageHeadCommitId)
    expect((await run(core.getSandbox(main.id))).headCommit).toEqual(merged.mainSandbox.headCommit)
    expect(await run(store.compareAndSwapChangeset(child.id, child, { ...child, status: "open" }))).toBe(false)
    expect((await run(store.getChangeset(child.id)))?.status).toBe("merged")
    const replay = await run(core.mergeChangeset(alice, child.id, "person"))
    expect(replay.changeset.landReceipt).toEqual(merged.changeset.landReceipt)
    const late = await run(Effect.result(core.recordCommit(alice, main.id, { sha: parent.storageSnapshot!.headCommitId, message: "late hook", author: "alice", branch: "main" })))
    expect(Result.isFailure(late)).toBe(true)
    expect((await run(core.getSandbox(main.id))).storageHeadCommitId).toBe(merged.mainSandbox.storageHeadCommitId)
  }))

  it("freezes approval and display commit identity; changed source never marks merged", async () => fixture(async ({ core, store, main, commit, tree }) => {
    const fork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id }))
    await commit(fork, "one.txt", "one")
    const cs = await run(core.createChangeset(alice, { sandboxId: fork.id, title: "Frozen", requestId: "frozen" }))
    const prior = await tree()
    await commit(fork, "two.txt", "two")
    expect((await run(store.getChangeset(cs.id)))?.storageSnapshot).toEqual(cs.storageSnapshot)
    expect((await run(store.getChangeset(cs.id)))?.commits).toEqual(cs.commits)
    expect(Result.isFailure(await run(Effect.result(core.mergeChangeset(alice, cs.id, "person"))))).toBe(true)
    expect((await run(store.getChangeset(cs.id)))?.status).toBe("open")
    expect((await tree()).main.commitId).toBe(prior.main.commitId)
  }))

  it("denies unauthorized first claimant, then lets the storage maintainer land; agents never merge", async () => fixture(async ({ core, main, commit }) => {
    const fork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id }))
    await commit(fork, "authorized.txt", "approved")
    const cs = await run(core.createChangeset(alice, { sandboxId: fork.id, title: "Role", requestId: "role" }))
    expect(Result.isFailure(await run(Effect.result(core.mergeChangeset(bob, cs.id, "person"))))).toBe(true)
    expect(Result.isFailure(await run(Effect.result(core.mergeChangeset(alice, cs.id))))).toBe(true)
    expect((await run(core.mergeChangeset(alice, cs.id, "person"))).changeset.status).toBe("merged")
  }))

  it("recovers actual landing after a failed app read and allows another entitled person to finalize the original receipt", async () => fixture(async ({ core, raw, store, main, commit, tree, failRead }) => {
    await run(raw.grantRole({ actor: "alice", repoId: "demo/repo", targetActor: "bob", role: "maintainer" }))
    const fork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id }))
    await commit(fork, "recovery.txt", "recover me")
    const cs = await run(core.createChangeset(alice, { sandboxId: fork.id, title: "Recovery", requestId: "recovery" }))
    failRead(true)
    expect(Result.isFailure(await run(Effect.result(core.mergeChangeset(alice, cs.id, "person"))))).toBe(true)
    const landed = await tree()
    expect(landed.entries.map((entry) => entry.path)).toEqual(["recovery.txt"])
    expect((await run(store.getChangeset(cs.id)))?.status).toBe("open")
    failRead(false)
    await run(raw.grantRole({ actor: "alice", repoId: "demo/repo", targetActor: "alice", role: "viewer" }))
    expect(Result.isFailure(await run(Effect.result(core.mergeChangeset(alice, cs.id, "person"))))).toBe(true)
    const recovered = await run(core.mergeChangeset(bob, cs.id, "person"))
    expect(recovered.changeset.landReceipt?.landedCommitId).toBe(landed.main.commitId)
    expect((await tree()).main.commitId).toBe(landed.main.commitId)
  }))

  it("rejects empty label-only changes without inventing a merge commit and reuses a failed persisted request", async () => fixture(async ({ core, main, tree, commit }) => {
    const fork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id }))
    await run(core.recordCommit(alice, fork.id, { sha: "display-label", message: "not storage", author: "alice", branch: fork.branch }))
    const before = await tree()
    expect(Result.isFailure(await run(Effect.result(core.createChangeset(alice, { sandboxId: fork.id, title: "Empty" }))))).toBe(true)
    expect((await tree()).main.commitId).toBe(before.main.commitId)
    const pending = (await run(core.listChangesets("demo", "repo")))[0]!
    expect(pending.status).toBe("capturing")
    await commit(fork, "ready.txt", "real content now")
    const retried = await run(core.createChangeset(alice, { sandboxId: fork.id, title: "Empty", requestId: pending.id.slice(3) }))
    expect(retried.id).toBe(pending.id)
    expect(retried.status).toBe("open")
    expect(retried.storageSnapshot).toBeDefined()
  }))
  it("keeps healthy rows available while marking legacy and denied heads unverified, and filters before projection", async () => fixture(async ({ core, store, main, projectionCalls, blockFork }) => {
    const fork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id }))
    const historical = { sha: "old-display-only", author: "alice", message: "Historical", branch: "legacy", timestamp: 1 }
    await run(store.saveSandbox({ ...fork, id: "legacy", commits: [historical], headCommit: historical, storageHeadCommitId: "unverified-old-head" }))
    await run(store.saveSandbox({ ...fork, id: "stopped", status: "stopped" }))
    await run(store.saveSandbox({ ...fork, id: "hidden", repo: { org: "unapproved", repo: "private", defaultBranch: "main" } }))
    const storedBeforeRead = JSON.stringify(await run(store.getSandbox(fork.id)))
    projectionCalls.length = 0
    const rows = await run(core.listSandboxes(alice))
    expect(rows.find(row => row.id === fork.id)?.storageHeadCommitId).toBeDefined()
    expect(rows.find(row => row.id === "legacy")).toMatchObject({ storageReadError: "unavailable", commits: [historical] })
    expect(rows.find(row => row.id === "legacy")?.storageHeadCommitId).toBeUndefined()
    expect(projectionCalls.sort()).toEqual([fork.id, "legacy"].sort())
    expect(JSON.stringify(await run(store.getSandbox(fork.id)))).toBe(storedBeforeRead)
    expect(rows.some(row => row.id === "hidden" || row.id === "stopped")).toBe(false)
    const secret = "projection-router-fixture-secret"
    const token = await run(signUserToken(alice, secret))
    const response = await run(handleRequest(new Request("https://fixture/api/sandboxes", { headers: { authorization: "Bearer " + token } }), {
      hub: core, auth: { sessionSecret: secret, maintainerLogins: new Set(["alice"]), allowDevLogin: false },
      terminal: { exec: () => Effect.die("Read executed terminal"), screen: () => Effect.die("Read opened terminal"), send: () => Effect.die("Read wrote terminal") },
      ws: { upgrade: () => Effect.die("Read upgraded socket") },
    }))
    expect(response.status).toBe(200)
    const roster = await response.json()
    expect(roster.sandboxes).toHaveLength(rows.length)
    expect(roster.sandboxes).toContainEqual(expect.objectContaining({ id: "legacy", storageReadError: "unavailable" }))
    expect(roster.sandboxes).toContainEqual(expect.objectContaining({ id: fork.id, storageHeadCommitId: expect.any(String) }))
    blockFork(fork.id)
    const denied = await run(core.listSandboxes(alice))
    expect(denied.find(row => row.id === fork.id)?.storageReadError).toBe("forbidden")
    expect(denied.find(row => row.id === fork.id)?.storageHeadCommitId).toBeUndefined()
    expect(denied.some(row => row.id === main.id)).toBe(true)
    expect((await run(Effect.result(core.getSandbox(fork.id))))._tag).toBe("Failure")
    projectionCalls.length = 0
    const quotaBeforeStop = await run(core.quotaOf(alice))
    expect((await run(core.requestStopSandbox(alice, "legacy"))).status).toBe("stopping")
    expect(projectionCalls).toEqual([])
    expect((await run(core.quotaOf(alice))).activeSandboxes).toBe(quotaBeforeStop.activeSandboxes)
  }))

  it("replays an authorized completed capture after recovery without starting new capture work", async () => fixture(async ({ core, main, commit }) => {
    const fork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id }))
    await commit(fork, "replay.txt", "retained review")
    const request = { sandboxId: fork.id, title: "Completed capture", requestId: "completed-replay" }
    const captured = await run(core.createChangeset(alice, request))
    const pending = await run(core.requestStopSandbox(alice, fork.id))
    await run(core.finalizeStopSandbox(alice, fork.id, { sandboxId: fork.id, operationId: pending.stopOperationId!, outcome: "compute-absent", computeStopped: true, absenceVerified: true, checkpointAvailable: false }))
    expect(await run(core.createChangeset(alice, request))).toEqual(captured)
    expect((await run(Effect.result(core.createChangeset(alice, { ...request, title: "New capture", requestId: "new-after-recovery" }))))._tag).toBe("Failure")
    expect((await run(Effect.result(core.createChangeset(alice, { ...request, title: "Different intent" }))))._tag).toBe("Failure")
    expect((await run(Effect.result(core.createChangeset(bob, request))))._tag).toBe("Failure")
  }))

  it("completes an already-authorized storage-only capture when Stop wins during its receipt", async () => fixture(async ({ core, store, main, commit, pauseCapture }) => {
    const fork = await run(core.forkSandbox(alice, { sourceSandboxId: main.id }))
    await commit(fork, "overlap.txt", "reviewed durable data")
    const pause = await pauseCapture()
    const request = { sandboxId: fork.id, title: "Overlapping capture", requestId: "overlapping-capture" }
    const capturing = run(core.createChangeset(alice, request))
    await pause.entered()
    const pending = await run(core.requestStopSandbox(alice, fork.id))
    await run(core.finalizeStopSandbox(alice, fork.id, { sandboxId: fork.id, operationId: pending.stopOperationId!, outcome: "compute-absent", computeStopped: true, absenceVerified: true, checkpointAvailable: false }))
    await pause.release()
    const completed = await capturing
    expect(completed.status).toBe("open")
    expect(completed.storageSnapshot).toBeDefined()
    expect((await run(store.getChangeset(completed.id)))?.status).toBe("open")
    expect(await run(core.createChangeset(alice, request))).toEqual(completed)
    expect((await run(core.getSandbox(fork.id, false))).status).toBe("recovery-required")
  }))

})
