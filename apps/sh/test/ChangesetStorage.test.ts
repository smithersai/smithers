import { DatabaseSync } from "node:sqlite"
import { Effect, Layer, Result } from "effect"
import { describe, expect, it } from "vitest"
import { Hub, HubLive, HubStorageError, makeDoSqlExecutor, MetadataStore, MetadataStoreMemory, MetadataStoreSql, ObjectStore, ObjectStoreMemory, type HubService } from "../worker/citc/index.ts"

const repoId = "acme/source"
const mainId = "main-acme-source"
const landInput = (snapshotId: string) => ({ actor: "will", repoId, snapshotId, operationId: `land-${snapshotId}`, mainSandboxId: mainId, isTrustedMainOwner: (owner: string) => owner === "will" })

const fixture = Effect.gen(function* () {
  const hub = yield* Hub
  yield* hub.createRepo({ actor: "will", org: "acme", name: "source", visibility: "public" })
  const base = yield* hub.resolveRef("will", repoId, "main")
  yield* hub.createSandbox({ actor: "will", sandboxId: mainId, mounts: [{ repoId, ref: "main" }] })
  yield* hub.createSandbox({ actor: "alice", sandboxId: "fork-a", mounts: [{ repoId, commitId: base.commitId }] })
  return { hub, base: base.commitId }
})

const commitFile = (hub: HubService, actor: string, ref: string, path: string, content: string) => Effect.gen(function* () {
  const sha256 = yield* hub.putBlob(actor, new TextEncoder().encode(content))
  return yield* hub.commit({ actor, repoId, targetRef: ref, message: `write ${path}`, delta: [{ path, op: "put", mode: 0o100644, sha256 }] })
})

const capture = (hub: HubService, snapshotId = "snapshot-a", sandboxId = "fork-a", parentSnapshotId?: string) => hub.captureChangeset({ actor: "alice", repoId, sandboxId, snapshotId, ...(parentSnapshotId ? { parentSnapshotId } : {}) })

const run = async <A, E>(kind: "Memory" | "SQLite", program: Effect.Effect<A, E, Hub | MetadataStore | ObjectStore>) => {
  const db = kind === "SQLite" ? new DatabaseSync(":memory:") : undefined
  const metadata = db ? MetadataStoreSql(makeDoSqlExecutor({ exec: (query, ...bindings) => {
    const statement = db.prepare(query)
    if (statement.columns().length > 0) return { toArray: () => statement.all(...bindings as Array<string | number | null>) as Array<Record<string, unknown>> }
    const result = statement.run(...bindings as Array<string | number | null>)
    return { toArray: () => [], rowsWritten: Number(result.changes) }
  } })) : MetadataStoreMemory
  const layer = HubLive.pipe(Layer.provideMerge(Layer.mergeAll(metadata, ObjectStoreMemory())))
  try { return await Effect.runPromise(Effect.provide(program, layer)) } finally { db?.close() }
}

describe.each(["Memory", "SQLite"] as const)("immutable changeset storage: %s", (kind) => {
  it("lands committed bytes with independent main edits, advances the pinned mount, excludes drafts, and replays the original receipt after later writes", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub } = yield* fixture
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "change.txt", "reviewed source")
      const snapshot = yield* capture(hub)
      const dirty = yield* hub.putBlob("alice", new TextEncoder().encode("private draft"))
      yield* hub.saveOverlay({ actor: "alice", sandboxId: "fork-a", overlay: [{ repoId, path: "private.txt", op: "put", mode: 0o100644, sha256: dirty }] })
      const independent = yield* commitFile(hub, "will", "main", "independent.txt", "keep me")
      const receipt = yield* hub.landChangeset(landInput(snapshot.snapshotId))
      expect(receipt.previousMainCommitId).toBe(independent.commitId)
      expect(receipt.headCommitId).toBe(snapshot.headCommitId)
      const tree = yield* hub.getTree("will", repoId, receipt.landedCommitId)
      expect(tree.map((entry) => entry.path)).toEqual(["change.txt", "independent.txt"])
      const source = tree.find((entry) => entry.path === "change.txt")!
      expect(new TextDecoder().decode(yield* hub.getBlob("will", source.sha256))).toBe("reviewed source")
      expect((yield* hub.getPublicSandboxCommit("bob", mainId, repoId)).commitId).toBe(receipt.landedCommitId)
      expect((yield* hub.getSandbox("alice", "fork-a")).overlay).toHaveLength(1)
      const later = yield* commitFile(hub, "will", "main", "later.txt", "later")
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "after-review.txt", "new change")
      expect(yield* hub.landChangeset(landInput(snapshot.snapshotId))).toEqual(receipt)
      expect((yield* hub.resolveRef("will", repoId, "main")).commitId).toBe(later.commitId)
      expect(yield* capture(hub)).toEqual(snapshot)
    }))
  })

  it("binds the landing receipt to the exact operation and snapshot", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub } = yield* fixture
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "first.txt", "first")
      const first = yield* capture(hub)
      const original = landInput(first.snapshotId)
      const landed = yield* hub.landChangeset(original)
      const otherKey = { ...original, operationId: "second-operation" }
      const duplicate = yield* Effect.result(hub.landChangeset(otherKey))
      expect(Result.isFailure(duplicate) && duplicate.failure._tag).toBe("HubConflictError")
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "second.txt", "second")
      const next = yield* capture(hub, "next-snapshot")
      const reused = yield* Effect.result(hub.landChangeset({ ...original, snapshotId: next.snapshotId }))
      expect(Result.isFailure(reused) && reused.failure._tag).toBe("HubConflictError")
      expect((yield* hub.resolveRef("will", repoId, "main")).commitId).toBe(landed.landedCommitId)
      const second = yield* hub.landChangeset({ ...otherKey, snapshotId: next.snapshotId })
      expect(second.operationId).toBe(otherKey.operationId)
      expect(second.snapshotId).toBe(next.snapshotId)
    }))
  })

  it("rejects empty/unproven snapshots, stale source heads, wrong operation input, and non-maintainer landers without moving main", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, base } = yield* fixture
      expect(Result.isFailure(yield* Effect.result(capture(hub)))).toBe(true)
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "a.txt", "a")
      const snapshot = yield* capture(hub)
      expect(Result.isFailure(yield* Effect.result(hub.landChangeset({ ...landInput(snapshot.snapshotId), actor: "alice" })))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(hub.landChangeset(landInput("unverified"))))).toBe(true)
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "new.txt", "new")
      expect(Result.isFailure(yield* Effect.result(hub.landChangeset(landInput(snapshot.snapshotId))))).toBe(true)
      expect((yield* hub.resolveRef("will", repoId, "main")).commitId).toBe(base)
      const meta = yield* MetadataStore
      expect(yield* meta.get("changeset_land_operation", `${repoId}:land-${snapshot.snapshotId}`)).toBeUndefined()
    }))
  })

  it("requires parent landing and merges only a verified child's delta after its parent lands", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub } = yield* fixture
      const parentCommit = yield* commitFile(hub, "alice", "stacks/alice/fork-a", "parent.txt", "parent")
      const parent = yield* capture(hub, "parent")
      const draft = yield* hub.putBlob("alice", new TextEncoder().encode("unpublished parent draft"))
      yield* hub.saveOverlay({ actor: "alice", sandboxId: "fork-a", overlay: [{ repoId, path: "private.txt", op: "put", mode: 0o100644, sha256: draft }] })
      const child = yield* hub.forkSandbox({ actor: "alice", sourceSandboxId: "fork-a", newSandboxId: "fork-child", independentRef: true })
      expect(child.mounts[0]!.forkBaseCommitId).toBe(parent.headCommitId)
      expect(child.mounts[0]!.baseCommitId).toBe(parentCommit.commitId)
      expect(child.overlay).toEqual([])
      yield* commitFile(hub, "alice", "stacks/alice/fork-child", "child.txt", "child")
      const childSnapshot = yield* capture(hub, "child", "fork-child", parent.snapshotId)
      expect(Result.isFailure(yield* Effect.result(hub.landChangeset(landInput(childSnapshot.snapshotId))))).toBe(true)
      yield* hub.landChangeset(landInput(parent.snapshotId))
      const receipt = yield* hub.landChangeset(landInput(childSnapshot.snapshotId))
      expect((yield* hub.getTree("will", repoId, receipt.landedCommitId)).map((entry) => entry.path)).toEqual(["child.txt", "parent.txt"])
    }))
  })

  it("rejects overlapping main changes and unsafe shared-main draft state without publishing any receipt", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub } = yield* fixture
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "same.txt", "source")
      const snapshot = yield* capture(hub)
      const current = yield* commitFile(hub, "will", "main", "same.txt", "main")
      const conflict = yield* Effect.result(hub.landChangeset(landInput(snapshot.snapshotId)))
      expect(Result.isFailure(conflict) && conflict.failure).toMatchObject({ _tag: "HubConflictError", conflicts: ["same.txt"] })
      const dirty = yield* hub.putBlob("will", new TextEncoder().encode("unpublished"))
      yield* hub.saveOverlay({ actor: "will", sandboxId: mainId, overlay: [{ repoId, path: "draft.txt", op: "put", mode: 0o100644, sha256: dirty }] })
      expect(Result.isFailure(yield* Effect.result(hub.landChangeset(landInput(snapshot.snapshotId))))).toBe(true)
      expect((yield* hub.resolveRef("will", repoId, "main")).commitId).toBe(current.commitId)
    }))
  })

  it("does not publish ref, receipt or shared mount when manifest persistence fails", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, base } = yield* fixture
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "source.txt", "source")
      const snapshot = yield* capture(hub)
      const objects = yield* ObjectStore
      const meta = yield* MetadataStore
      const failedLayer = Layer.fresh(HubLive).pipe(Layer.provide(Layer.mergeAll(Layer.succeed(MetadataStore, meta), Layer.succeed(ObjectStore, { ...objects, put: () => Effect.fail(new HubStorageError({ operation: "fixture.put", message: "Storage unavailable" })) }))))
      const failed = yield* Effect.result(Effect.gen(function* () { return yield* (yield* Hub).landChangeset(landInput(snapshot.snapshotId)) }).pipe(Effect.provide(failedLayer)))
      expect(Result.isFailure(failed)).toBe(true)
      expect((yield* hub.resolveRef("will", repoId, "main")).commitId).toBe(base)
      expect((yield* hub.getPublicSandboxCommit("bob", mainId, repoId)).commitId).toBe(base)
      expect(yield* meta.get("changeset_land_operation", `${repoId}:land-${snapshot.snapshotId}`)).toBeUndefined()
    }))
  })

  it("atomically rejects stale multi-key checks without partially publishing ref or receipt", async () => {
    await run(kind, Effect.gen(function* () {
      const meta = yield* MetadataStore
      yield* meta.put("race", "main", "old")
      const transaction = { checks: [{ namespace: "race", key: "main", expectedJson: "old" }, { namespace: "race", key: "receipt", expectedJson: undefined }], writes: [{ namespace: "race", key: "main", valueJson: "new" }, { namespace: "race", key: "receipt", valueJson: "receipt" }] }
      const results = yield* Effect.all([meta.atomic(transaction), meta.atomic(transaction)], { concurrency: 2 })
      expect([...results].sort()).toEqual([false, true])
      expect(yield* meta.get("race", "main")).toBe("new")
      expect(yield* meta.get("race", "receipt")).toBe("receipt")
    }))
  })

  it.each(["main", "source", "role"] as const)("rejects a %s change racing the final publication", async (race) => {
    await run(kind, Effect.gen(function* () {
      const { hub, base } = yield* fixture
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "source.txt", "reviewed")
      const snapshot = yield* capture(hub)
      const objects = yield* ObjectStore
      const metadata = yield* MetadataStore
      let competingHead: string | undefined
      const racing = { ...metadata, atomic: (transaction: Parameters<typeof metadata.atomic>[0]) => Effect.gen(function* () {
        if (transaction.writes.some((write) => write.namespace === "changeset_land_operation")) {
          if (race === "role") {
            yield* hub.grantRole({ actor: "will", repoId, targetActor: "will", role: "viewer" })
          } else {
            const commit = yield* commitFile(hub, race === "main" ? "will" : "alice", race === "main" ? "main" : "stacks/alice/fork-a", "racing.txt", "raced")
            competingHead = commit.commitId
          }
        }
        return yield* metadata.atomic(transaction)
      }).pipe(Effect.mapError(() => new HubStorageError({ operation: "fixture.atomic.race", message: "Racing atomic fixture failed" }))) }
      const layer = Layer.fresh(HubLive).pipe(Layer.provide(Layer.mergeAll(Layer.succeed(MetadataStore, racing), Layer.succeed(ObjectStore, objects))))
      const failed = yield* Effect.result(Effect.gen(function* () { return yield* (yield* Hub).landChangeset(landInput(snapshot.snapshotId)) }).pipe(Effect.provide(layer)))
      expect(Result.isFailure(failed) && failed.failure).toMatchObject({ _tag: "HubConflictError" })
      expect((yield* hub.resolveRef("will", repoId, "main")).commitId).toBe(race === "main" ? competingHead : base)
      expect((yield* hub.getPublicSandboxCommit("bob", mainId, repoId)).commitId).toBe(base)
      expect(yield* metadata.get("changeset_land_operation", `${repoId}:land-${snapshot.snapshotId}`)).toBeUndefined()
      if (race === "main") {
        const receipt = yield* hub.landChangeset(landInput(snapshot.snapshotId))
        expect(receipt.previousMainCommitId).toBe(competingHead)
        expect((yield* hub.getTree("will", repoId, receipt.landedCommitId)).map((entry) => entry.path)).toEqual(["racing.txt", "source.txt"])
      }
    }))
  })

  it("recovers an authoritative atomic receipt when the storage acknowledgement fails after commit", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub } = yield* fixture
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "source.txt", "reviewed")
      const snapshot = yield* capture(hub)
      const objects = yield* ObjectStore
      const metadata = yield* MetadataStore
      const uncertain = { ...metadata, atomic: (transaction: Parameters<typeof metadata.atomic>[0]) => Effect.gen(function* () {
        const stored = yield* metadata.atomic(transaction)
        if (transaction.writes.some((write) => write.namespace === "changeset_land_operation")) return yield* Effect.fail(new HubStorageError({ operation: "fixture.ack", message: "Storage acknowledgement unavailable" }))
        return stored
      }) }
      const layer = Layer.fresh(HubLive).pipe(Layer.provide(Layer.mergeAll(Layer.succeed(MetadataStore, uncertain), Layer.succeed(ObjectStore, objects))))
      const failed = yield* Effect.result(Effect.gen(function* () { return yield* (yield* Hub).landChangeset(landInput(snapshot.snapshotId)) }).pipe(Effect.provide(layer)))
      expect(Result.isFailure(failed)).toBe(true)
      const before = yield* metadata.get("changeset_land_operation", `${repoId}:land-${snapshot.snapshotId}`)
      expect(before).toBeDefined()
      const receipt = yield* hub.landChangeset(landInput(snapshot.snapshotId))
      expect(receipt).toEqual(JSON.parse(before!))
      expect((yield* hub.resolveRef("will", repoId, "main")).commitId).toBe(receipt.landedCommitId)
      expect(yield* objects.has(receipt.manifestSha256)).toBe(true)
    }))
  })

  it("returns one exact receipt for simultaneous duplicate landing operations", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub } = yield* fixture
      yield* commitFile(hub, "alice", "stacks/alice/fork-a", "source.txt", "reviewed")
      const snapshot = yield* capture(hub)
      const objects = yield* ObjectStore
      const metadata = yield* MetadataStore
      let winner: unknown
      const overlapping = { ...metadata, atomic: (transaction: Parameters<typeof metadata.atomic>[0]) => Effect.gen(function* () {
        if (transaction.writes.some((write) => write.namespace === "changeset_land_operation")) winner = yield* hub.landChangeset(landInput(snapshot.snapshotId))
        return yield* metadata.atomic(transaction)
      }).pipe(Effect.mapError(() => new HubStorageError({ operation: "fixture.atomic.overlap", message: "Overlapping atomic fixture failed" }))) }
      const layer = Layer.fresh(HubLive).pipe(Layer.provide(Layer.mergeAll(Layer.succeed(MetadataStore, overlapping), Layer.succeed(ObjectStore, objects))))
      const result = yield* Effect.gen(function* () { return yield* (yield* Hub).landChangeset(landInput(snapshot.snapshotId)) }).pipe(Effect.provide(layer))
      expect(result).toEqual(winner)
      expect((yield* hub.getSandbox("will", mainId)).generation).toBe(2)
    }))
  })
})
