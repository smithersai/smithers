import { DatabaseSync } from "node:sqlite"
import { Effect, Layer, Result } from "effect"
import { describe, expect, it } from "vitest"
import { Hub, HubLive, HubStorageError, computeGitTreeOid, hashGitBlob, makeDoSqlExecutor, MetadataStore, MetadataStoreMemory, MetadataStoreSql, ObjectStore, ObjectStoreMemory, type SourceSnapshotInput } from "../worker/citc/index.ts"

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

const fixture = Effect.gen(function* () {
  const hub = yield* Hub
  yield* hub.createRepo({ actor: "will", org: "acme", name: "source", visibility: "public" })
  const bootstrap = yield* hub.resolveRef("will", "acme/source", "main")
  yield* hub.createSandbox({ actor: "will", sandboxId: "main-acme-source", mounts: [{ repoId: "acme/source", ref: "main" }] })
  const bytes = new TextEncoder().encode("upstream contents")
  const sha256 = yield* hub.putBlob("will", bytes)
  const entries = [{ path: "src/a.ts", kind: "file" as const, mode: 0o100755, size: bytes.length, sha256 }]
  const input: SourceSnapshotInput = { actor: "will", repoId: "acme/source", canonicalRepo: "acme/source", defaultBranch: "main", sourceCommitOid: "a".repeat(40), expectedTreeOid: computeGitTreeOid(entries, new Map([[entries[0]!.path, hashGitBlob(bytes)]])), bootstrapCommitId: bootstrap.commitId, entries, sharedMain: { sandboxId: "main-acme-source", isTrustedOwner: (owner) => owner === "will" } }
  return { hub, input }
})

const freshFixture = Effect.gen(function* () {
  const hub = yield* Hub
  const bytes = new TextEncoder().encode("first source")
  const sha256 = yield* hub.putBlob("will", bytes)
  const entries = [{ path: "nested/source.txt", kind: "file" as const, mode: 0o100644, size: bytes.length, sha256 }]
  const input: SourceSnapshotInput = { actor: "will", repoId: "acme/fresh", canonicalRepo: "acme/fresh", defaultBranch: "release/x", sourceCommitOid: "a".repeat(40), expectedTreeOid: computeGitTreeOid(entries, new Map([[entries[0]!.path, hashGitBlob(bytes)]])), entries, sharedMain: { sandboxId: "main-acme-fresh", isTrustedOwner: (owner) => owner === "will" } }
  return { hub, input }
})
const unpublished = (metadata: import("../worker/citc/MetadataStore.ts").MetadataStoreService, repoId: string, sandboxId: string) => Effect.gen(function* () {
  expect(yield* metadata.get("repo", repoId)).toBeUndefined()
  expect(yield* metadata.list("acl", repoId + ":")).toEqual([])
  expect(yield* metadata.list("ref", repoId + ":")).toEqual([])
  expect(yield* metadata.list("commit", repoId + ":")).toEqual([])
  expect(yield* metadata.get("sandbox", sandboxId)).toBeUndefined()
  expect(yield* metadata.get("source_snapshot", repoId)).toBeUndefined()
  expect(yield* metadata.get("repository_bootstrap", repoId)).toBeUndefined()
})

describe.each(["Memory", "SQLite"] as const)("verified source snapshot: %s", (kind) => {
  it("first install publishes repo, ACL, source commit, default ref, shared mount and receipt in one transaction", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const metadata = yield* MetadataStore
      const atomic = metadata.atomic
      let publications = 0
      Object.assign(metadata, { atomic: (transaction: Parameters<typeof atomic>[0]) => Effect.gen(function* () {
        yield* unpublished(metadata, input.repoId, input.sharedMain.sandboxId)
        expect(new Set(transaction.writes.map((write) => write.namespace))).toEqual(new Set(["repo", "acl", "commit", "ref", "sandbox", "source_snapshot"]))
        publications++
        return yield* atomic(transaction)
      }) })
      const receipt = yield* hub.installSourceSnapshot(input)
      expect(publications).toBe(1)
      expect((yield* hub.getCommit("will", input.repoId, receipt.commitId)).parentIds).toEqual([])
      expect((yield* hub.getPublicSandboxCommit("reader", input.sharedMain.sandboxId, input.repoId)).commitId).toBe(receipt.commitId)
      expect(yield* hub.getRole("will", input.repoId)).toBe("maintainer")
      expect((yield* hub.listRepos("reader"))[0]?.id).toBe(input.repoId)
      expect(yield* hub.installSourceSnapshot(input)).toEqual(receipt)
      const later = yield* hub.commit({ actor: "will", repoId: input.repoId, targetRef: input.defaultBranch, message: "later", delta: [] })
      expect(yield* hub.installSourceSnapshot(input)).toEqual(receipt)
      expect((yield* hub.resolveRef("will", input.repoId, input.defaultBranch)).commitId).toBe(later.commitId)
    }))
  })
  it("failed first publication leaves no repository, grant, ref, commit, mount or receipt", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const metadata = yield* MetadataStore
      const atomic = metadata.atomic
      Object.assign(metadata, { atomic: () => Effect.fail(new HubStorageError({ operation: "test.publication", message: "Publication failed" })) })
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
      yield* unpublished(metadata, input.repoId, input.sharedMain.sandboxId)
      expect(yield* hub.listRepos("will")).toEqual([])
      Object.assign(metadata, { atomic })
      expect((yield* hub.installSourceSnapshot(input)).gitTreeOid).toBe(input.expectedTreeOid)
    }))
  })
  it("concurrent first installs coalesce exactly and reject different verified sources", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const receipts = yield* Effect.all([hub.installSourceSnapshot(input), hub.installSourceSnapshot(input)], { concurrency: "unbounded" })
      expect(receipts[0]).toEqual(receipts[1])
      const other = yield* Effect.result(hub.installSourceSnapshot({ ...input, sourceCommitOid: "b".repeat(40) }))
      expect(Result.isFailure(other)).toBe(true)
    }))
  })
  it("publishes only one of two competing first source identities", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const outcomes = yield* Effect.all([hub.installSourceSnapshot(input), hub.installSourceSnapshot({ ...input, sourceCommitOid: "b".repeat(40) })].map(Effect.result), { concurrency: "unbounded" })
      expect(outcomes.filter(Result.isSuccess)).toHaveLength(1)
      expect(outcomes.filter(Result.isFailure)).toHaveLength(1)
      const winner = outcomes.find(Result.isSuccess)!
      const receipt = yield* hub.getSourceSnapshot("will", input.repoId)
      expect(receipt).toEqual(winner.success)
      expect((yield* hub.getPublicSandboxCommit("reader", input.sharedMain.sandboxId, input.repoId)).commitId).toBe(winner.success.commitId)
      const metadata = yield* MetadataStore
      expect(yield* metadata.list("commit", input.repoId + ":")).toHaveLength(1)
    }))
  })
  it("recovers a lost first-publication response without recreating the repo or rewinding", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const metadata = yield* MetadataStore
      const atomic = metadata.atomic
      Object.assign(metadata, { atomic: (transaction: Parameters<typeof atomic>[0]) => atomic(transaction).pipe(Effect.flatMap(() => Effect.fail(new HubStorageError({ operation: "test.firstLostResponse", message: "Lost response" })))) })
      const receipt = yield* hub.installSourceSnapshot(input)
      expect(yield* hub.installSourceSnapshot(input)).toEqual(receipt)
      expect((yield* hub.resolveRef("will", input.repoId, input.defaultBranch)).commitId).toBe(receipt.commitId)
      expect(yield* metadata.list("commit", input.repoId + ":")).toHaveLength(1)
    }))
  })
  it("refuses an untrusted creator or unknown existing metadata without publishing a repo", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const metadata = yield* MetadataStore
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot({ ...input, sharedMain: { ...input.sharedMain, isTrustedOwner: () => false } })))).toBe(true)
      yield* unpublished(metadata, input.repoId, input.sharedMain.sandboxId)
      yield* metadata.put("ref", `${input.repoId}:hidden`, JSON.stringify({ repoId: input.repoId, name: "hidden", commitId: "unknown", updatedAt: 0 }))
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
      expect(yield* metadata.get("repo", input.repoId)).toBeUndefined()
    }))
  })
  it("rejects private bootstrap and private receipt replay without changing ref or mount", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      const metadata = yield* MetadataStore
      const repo = JSON.parse((yield* metadata.get("repo", input.repoId))!) as { visibility: string }
      const ref = yield* metadata.get("ref", `${input.repoId}:main`)
      const mount = yield* metadata.get("sandbox", input.sharedMain.sandboxId)
      yield* metadata.put("repo", input.repoId, JSON.stringify({ ...repo, visibility: "private" }))
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
      expect(yield* metadata.get("ref", `${input.repoId}:main`)).toBe(ref)
      expect(yield* metadata.get("sandbox", input.sharedMain.sandboxId)).toBe(mount)
      yield* metadata.put("repo", input.repoId, JSON.stringify(repo))
      const receipt = yield* hub.installSourceSnapshot(input)
      const installedRef = yield* metadata.get("ref", `${input.repoId}:main`)
      const installedMount = yield* metadata.get("sandbox", input.sharedMain.sandboxId)
      yield* metadata.put("repo", input.repoId, JSON.stringify({ ...repo, visibility: "private" }))
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
      expect(Result.isFailure(yield* Effect.result(hub.getSourceSnapshot("will", input.repoId)))).toBe(true)
      expect(yield* metadata.get("ref", `${input.repoId}:main`)).toBe(installedRef)
      expect(yield* metadata.get("sandbox", input.sharedMain.sandboxId)).toBe(installedMount)
      expect(receipt.commitId).not.toBe(input.bootstrapCommitId)
    }))
  })
  it("uses verified staged blob metadata without re-downloading source bodies", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const objects = yield* ObjectStore
      Object.assign(objects, { get: () => Effect.fail(new HubStorageError({ operation: "test.download", message: "Source was downloaded twice" })) })
      expect((yield* hub.installSourceSnapshot(input)).gitTreeOid).toBe(input.expectedTreeOid)
    }))
  })
  it("rejects absent objects or corrupted verified identity records before any first publication", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* freshFixture
      const metadata = yield* MetadataStore
      const objects = yield* ObjectStore
      const has = objects.has
      Object.assign(objects, { has: () => Effect.succeed(false) })
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
      Object.assign(objects, { has })
      const key = input.entries[0]!.sha256
      for (const corrupt of ["null", "{}", JSON.stringify({ sha256: key, gitOid: "a".repeat(40), byteLength: input.entries[0]!.size }), JSON.stringify({ sha256: key, gitOid: "x", byteLength: input.entries[0]!.size }), JSON.stringify({ sha256: key, gitOid: "a".repeat(40), byteLength: -1 })]) {
        yield* metadata.put("verified_git_blob", key, corrupt)
        expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
        yield* unpublished(metadata, input.repoId, input.sharedMain.sandboxId)
      }
    }))
  })
  it("atomically installs real bytes and keeps upstream and CitC identities separate; exact replay never rewinds", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      const receipt = yield* hub.installSourceSnapshot(input)
      expect(receipt.sourceCommitOid).toBe(input.sourceCommitOid)
      expect(receipt.commitId).not.toBe(input.sourceCommitOid)
      expect(receipt.gitTreeOid).toBe(input.expectedTreeOid)
      expect((yield* hub.getPublicSandboxCommit("reader", input.sharedMain.sandboxId, input.repoId)).commitId).toBe(receipt.commitId)
      expect((yield* hub.getTree("will", input.repoId, receipt.commitId)).filter((entry) => entry.kind !== "dir")).toEqual(input.entries)
      const later = yield* hub.commit({ actor: "will", repoId: input.repoId, targetRef: "main", message: "later", delta: [] })
      expect(yield* hub.installSourceSnapshot(input)).toEqual(receipt)
      expect(yield* hub.getSourceSnapshot("will", input.repoId)).toEqual(receipt)
      expect((yield* hub.resolveRef("will", input.repoId, "main")).commitId).toBe(later.commitId)
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot({ ...input, sourceCommitOid: "b".repeat(40) })))).toBe(true)
    }))
  })
  it("rejects malformed, missing, unsupported, duplicate, mismatched and unauthorized staged content without moving bootstrap", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      const first = input.entries[0]!
      const attempts = [
        { ...input, expectedTreeOid: "b".repeat(40) },
        { ...input, entries: [first, first] },
        { ...input, entries: [{ ...first, path: "/a" }] },
        { ...input, entries: [{ ...first, mode: 0o160000 }] },
        { ...input, entries: [{ ...first, kind: "symlink" as const, target: "target" }] },
        { ...input, entries: [{ ...first, sha256: "f".repeat(64) }] },
        { ...input, entries: [{ ...first, size: 999 }] },
        { ...input, defaultBranch: "master" },
        { ...input, actor: "reader" },
        { ...input, sharedMain: { ...input.sharedMain, isTrustedOwner: () => false } },
      ]
      for (const attempt of attempts) expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(attempt)))).toBe(true)
      expect((yield* hub.resolveRef("will", input.repoId, "main")).commitId).toBe(input.bootstrapCommitId)
      expect(yield* hub.getSourceSnapshot("will", input.repoId)).toBeUndefined()
    }))
  })
  it("protects dirty shared mounts and edited history", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      yield* hub.saveOverlay({ actor: "will", sandboxId: input.sharedMain.sandboxId, overlay: [{ repoId: input.repoId, path: "draft", op: "put", mode: 0o100644, sha256: input.entries[0]!.sha256 }] })
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
      yield* hub.commit({ actor: "will", repoId: input.repoId, targetRef: "main", message: "edited", delta: [] })
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
    }))
  })
  it("imports verified symlink target bytes and nested executable entries", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      const target = "src/a.ts"
      const bytes = new TextEncoder().encode(target)
      const sha256 = yield* hub.putBlob("will", bytes)
      const entries = [...input.entries, { path: "entry", kind: "symlink" as const, mode: 0o120000, size: bytes.length, sha256, target }]
      const expectedTreeOid = computeGitTreeOid(entries, new Map([[input.entries[0]!.path, hashGitBlob(new TextEncoder().encode("upstream contents"))]]))
      const receipt = yield* hub.installSourceSnapshot({ ...input, entries, expectedTreeOid })
      const tree = yield* hub.getTree("will", input.repoId, receipt.commitId)
      expect(tree.find((entry) => entry.path === "entry")?.target).toBe(target)
      expect(tree.find((entry) => entry.path === "src")?.kind).toBe("dir")
      expect(tree.find((entry) => entry.path === "src/a.ts")?.mode).toBe(0o100755)
    }))
  })
  it("recovers the atomic receipt after a lost transaction response", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      const metadata = yield* MetadataStore
      const atomic = metadata.atomic
      Object.assign(metadata, { atomic: (transaction: Parameters<typeof atomic>[0]) => atomic(transaction).pipe(Effect.flatMap(() => Effect.fail(new HubStorageError({ operation: "test.lostResponse", message: "Lost response" })))) })
      const receipt = yield* hub.installSourceSnapshot(input)
      expect((yield* hub.resolveRef("will", input.repoId, "main")).commitId).toBe(receipt.commitId)
    }))
  })
  it("checks revoked ACL at the atomic publication boundary", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      const metadata = yield* MetadataStore
      const atomic = metadata.atomic
      Object.assign(metadata, { atomic: (transaction: Parameters<typeof atomic>[0]) => Effect.gen(function* () {
        yield* metadata.put("acl", `${input.repoId}:will`, JSON.stringify({ role: "viewer" }))
        return yield* atomic(transaction)
      }) })
      expect(Result.isFailure(yield* Effect.result(hub.installSourceSnapshot(input)))).toBe(true)
      expect((yield* hub.resolveRef("will", input.repoId, "main")).commitId).toBe(input.bootstrapCommitId)
      expect(yield* hub.getSourceSnapshot("will", input.repoId)).toBeUndefined()
    }))
  })
  it("coalesces concurrent exact imports into one receipt", async () => {
    await run(kind, Effect.gen(function* () {
      const { hub, input } = yield* fixture
      const receipts = yield* Effect.all([hub.installSourceSnapshot(input), hub.installSourceSnapshot(input)], { concurrency: "unbounded" })
      expect(receipts[0]).toEqual(receipts[1])
    }))
  })
})
