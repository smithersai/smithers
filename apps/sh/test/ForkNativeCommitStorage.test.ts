import { applyManifestDelta, encodeSfs1Manifest } from "../worker/citc/Manifest.ts"
import { sha256Hex } from "../worker/citc/GitFormat.ts"
import { DatabaseSync } from "node:sqlite"
import { Effect, Layer, Result } from "effect"
import { describe, expect, it } from "vitest"
import {
  Hub,
  HubLive,
  handleHubRequest,
  signAuthToken,
  computeGitTreeOid,
  hashGitBlob,
  makeDoSqlExecutor,
  MetadataStore,
  MetadataStoreMemory,
  MetadataStoreSql,
  ObjectStore,
  ObjectStoreMemory,
} from "../worker/citc/index.ts"

const run = async <A, E>(
  kind: "Memory" | "SQLite",
  program: Effect.Effect<A, E, Hub | MetadataStore | ObjectStore>,
) => {
  const db = kind === "SQLite" ? new DatabaseSync(":memory:") : undefined
  const metadata = db
    ? MetadataStoreSql(
        makeDoSqlExecutor({
          exec: (query, ...bindings) => {
            const statement = db.prepare(query)
            if (statement.columns().length > 0)
              return {
                toArray: () =>
                  statement.all(...(bindings as Array<string | number | null>)) as Array<
                    Record<string, unknown>
                  >,
              }
            const result = statement.run(...(bindings as Array<string | number | null>))
            return { toArray: () => [], rowsWritten: Number(result.changes) }
          },
        }),
      )
    : MetadataStoreMemory
  const layer = HubLive.pipe(Layer.provideMerge(Layer.mergeAll(metadata, ObjectStoreMemory())))
  try {
    return await Effect.runPromise(Effect.provide(program, layer))
  } finally {
    db?.close()
  }
}

const fixture = Effect.gen(function* () {
  const hub = yield* Hub
  yield* hub.createRepo({ actor: "owner", org: "demo", name: "repo", visibility: "public" })
  yield* hub.createSandbox({ actor: "owner", sandboxId: "main-box", mounts: [{ repoId: "demo/repo" }] })
  const fork = yield* hub.forkSandbox({
    actor: "owner",
    sourceSandboxId: "main-box",
    newSandboxId: "fork-box",
    independentRef: true,
  })
  const foreign = yield* hub.forkSandbox({
    actor: "owner",
    sourceSandboxId: "main-box",
    newSandboxId: "foreign-box",
    independentRef: true,
  })
  const mount = fork.mounts[0]!
  const secret = "fork-native-local-test-secret-only"
  const issuedAt = Date.now()
  const token = signAuthToken(secret, {
    actor: "owner",
    sandbox: "fork-box",
    repos: ["demo/repo"],
    iatMs: issuedAt,
    expMs: issuedAt + 60000,
  })
  const call = (path: string, init?: RequestInit) =>
    handleHubRequest(
      new Request(`http://local/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}` } }),
      { authSecret: secret },
    )
  const put = yield* call("blobs/auto", { method: "PUT", body: "native fork bytes" })
  expect(put.status).toBe(201)
  const blob = yield* Effect.promise(() => put.json() as Promise<{ sha256: string }>)
  const input = {
    expectedGeneration: fork.generation,
    baseCommitId: mount.baseCommitId,
    targetRef: mount.ref,
    message: "native commit",
    delta: [{ op: "put" as const, path: "nested/native.txt", sha256: blob.sha256, mode: 0o100644 }],
  }
  const post = (body: unknown, verified = false) =>
    call(`repos/demo/repo/commits${verified ? "/verified-tree" : ""}`, {
      method: "POST",
      body: JSON.stringify(body),
    })
  return { hub, fork, foreign, mount, call, post, input }
})

describe.each(["Memory", "SQLite"] as const)("native fork commit %s", (kind) => {
  it("accepts an independent committed public projection without a private parent pointer", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount } = yield* fixture
        const projected = yield* hub.createSandbox({
          actor: "projected-owner",
          sandboxId: "projected-box",
          mounts: [{ repoId: "demo/repo", commitId: mount.baseCommitId }],
        })
        expect(projected.parentSandboxId).toBeUndefined()
        expect(projected.mounts[0]!.ref).toBe("stacks/projected-owner/projected-box")
        const receipt = yield* hub.commit({
          actor: "projected-owner",
          sandboxScope: "projected-box",
          repoId: "demo/repo",
          targetRef: projected.mounts[0]!.ref,
          baseCommitId: mount.baseCommitId,
          expectedGeneration: projected.generation,
          message: "projected native commit",
          delta: [],
        })
        expect(receipt.sandboxGeneration).toBe(projected.generation + 1)
        expect((yield* hub.getSandbox("projected-owner", "projected-box")).mounts[0]!.baseCommitId).toBe(
          receipt.commitId,
        )
      }),
    ))
  it("atomically advances fork and manifest, recovers lost replies without rewinding later commits", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount, call, post, input } = yield* fixture
        const delegated = yield* call("sandboxes/fork-box")
        expect(yield* Effect.promise(() => delegated.json())).toMatchObject({
          commitProtocol: "sandbox-generation-v1",
        })
        const first = yield* post(input)
        expect(first.status).toBe(201)
        const accepted = yield* Effect.promise(() => first.json() as Promise<{ commitId: string }>)
        expect((yield* call(`repos/demo/repo/commits/${accepted.commitId}/tree.sfs1`)).status).toBe(200)
        expect((yield* hub.getTree("owner", "demo/repo", accepted.commitId)).map((e) => e.path)).toContain(
          "nested/native.txt",
        )
        const sbx = yield* hub.getSandbox("owner", "fork-box")
        expect(sbx.mounts[0]).toMatchObject({
          baseCommitId: accepted.commitId,
          forkBaseCommitId: mount.baseCommitId,
        })
        const stale = yield* call("sandboxes/fork-box/overlay", {
          method: "PUT",
          body: JSON.stringify({ expectedGeneration: sbx.generation - 1, overlay: [] }),
        })
        expect(stale.status).toBe(409)
        const flush = yield* call("sandboxes/fork-box/overlay", {
          method: "PUT",
          body: JSON.stringify({ expectedGeneration: sbx.generation, mounts: sbx.mounts, overlay: [] }),
        })
        expect(flush.status).toBe(200)
        const second = yield* post({
          ...input,
          baseCommitId: accepted.commitId,
          expectedGeneration: sbx.generation + 1,
          message: "second",
          delta: [],
        })
        expect(second.status).toBe(201)
        const later = yield* Effect.promise(() => second.json() as Promise<{ commitId: string }>)
        const retry = yield* post(input)
        expect(yield* Effect.promise(() => retry.json())).toMatchObject({ commitId: accepted.commitId })
        expect((yield* hub.resolveRef("owner", "demo/repo", mount.ref)).commitId).toBe(later.commitId)
        expect((yield* hub.getSandbox("owner", "fork-box")).mounts[0]!.baseCommitId).toBe(later.commitId)
        expect((yield* hub.resolveRef("owner", "demo/repo", "main")).commitId).toBe(mount.baseCommitId)
        expect((yield* call(`repos/demo/repo/commits/${accepted.commitId}/tree.sfs1`)).status).toBe(200)
      }),
    ))
  it("atomically removes an older flushed target overlay before a crash and rejects stale generations", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount, post, input } = yield* fixture
        const old = yield* hub.putBlob("owner", new TextEncoder().encode("OLD"), undefined, "fork-box")
        const saved = yield* hub.saveOverlay({
          actor: "owner",
          sandboxId: "fork-box",
          expectedGeneration: input.expectedGeneration,
          overlay: [{ repoId: "demo/repo", path: "nested/native.txt", op: "put", sha256: old }],
        })
        expect((yield* post(input)).status).toBe(409)
        const accepted = yield* post({ ...input, expectedGeneration: saved.generation })
        expect(accepted.status).toBe(201)
        const receipt = yield* Effect.promise(
          () => accepted.json() as Promise<{ commitId: string; sandboxGeneration: number }>,
        )
        // No trailing daemon flush: reopen storage exactly as after a crash.
        const reopened = yield* hub.getSandbox("owner", "fork-box")
        expect(reopened.overlay).toEqual([])
        expect(reopened.generation).toBe(receipt.sandboxGeneration)
        expect(reopened.mounts[0]!.baseCommitId).toBe(receipt.commitId)
        expect(
          (yield* hub.getTree("owner", "demo/repo", receipt.commitId)).find(
            (e) => e.path === "nested/native.txt",
          )!.sha256,
        ).toBe(input.delta[0]!.sha256)
        const replay = yield* post({ ...input, expectedGeneration: saved.generation })
        expect(yield* Effect.promise(() => replay.json())).toMatchObject(receipt)
        expect((yield* hub.resolveRef("owner", "demo/repo", mount.ref)).commitId).toBe(receipt.commitId)
      }),
    ))
  it("requires and checks exact committed Git tree before verified publication", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount, post, input } = yield* fixture
        const malformed = yield* post(input, true)
    expect(malformed.status).toBe(400)
    expect(yield* Effect.promise(()=>malformed.json())).not.toHaveProperty("code")
        expect((yield* post({ ...input, expectedGitTreeOid: "A".repeat(40) }, true)).status).toBe(400)
        const objects = yield* ObjectStore
        const candidateManifest = sha256Hex(
          encodeSfs1Manifest(
            applyManifestDelta([], input.delta).map((entry) =>
              entry.kind === "file"
                ? { ...entry, size: new TextEncoder().encode("native fork bytes").byteLength }
                : entry,
            ),
          ),
        )
        expect(yield* objects.has(candidateManifest)).toBe(false)
        expect((yield* post({ ...input, expectedGitTreeOid: "0".repeat(40) }, true)).status).toBe(400)
        expect(yield* objects.has(candidateManifest)).toBe(false)
        expect((yield* hub.resolveRef("owner", "demo/repo", mount.ref)).commitId).toBe(mount.baseCommitId)
        expect(Object.values((yield* hub.getSandbox("owner", "fork-box")).commitReceipts ?? {})).toEqual([])
        const tree = computeGitTreeOid(
          [
            {
              path: "nested/native.txt",
              kind: "file",
              mode: 0o100644,
              sha256: input.delta[0]!.sha256,
              size: 17,
            },
          ],
          new Map([["nested/native.txt", hashGitBlob(new TextEncoder().encode("native fork bytes"))]]),
        )
        expect(
          (yield* post(
            { ...input, expectedGitTreeOid: tree, delta: [...input.delta, { op: "mkdir", path: "empty" }] },
            true,
          )).status,
        ).toBe(400)
        expect(
          (yield* post(
            { ...input, expectedGitTreeOid: tree, delta: [{ ...input.delta[0], mode: 0o160000 }] },
            true,
          )).status,
        ).toBe(400)
        const success = yield* post({ ...input, expectedGitTreeOid: tree }, true)
        expect(success.status).toBe(201)
        expect(yield* Effect.promise(() => success.json())).toMatchObject({ gitTreeOid: tree })
      }),
    ))
  it("rejects invisible POSIX mode changes while retaining unchanged inherited file and directory modes", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount, post, input } = yield* fixture
        const tree = computeGitTreeOid(
          [
            {
              path: "nested/native.txt",
              kind: "file",
              mode: 0o100644,
              sha256: input.delta[0]!.sha256,
              size: 17,
            },
          ],
          new Map([["nested/native.txt", hashGitBlob(new TextEncoder().encode("native fork bytes"))]]),
        )
        // New 0600 file and 0700 directory hash exactly like their canonical Git counterparts.
        expect(
          (yield* post(
            { ...input, expectedGitTreeOid: tree, delta: [{ ...input.delta[0], mode: 0o100600 }] },
            true,
          )).status,
        ).toBe(400)
        expect(
          (yield* post(
            {
              ...input,
              expectedGitTreeOid: tree,
              delta: [{ op: "mkdir", path: "nested", mode: 0o040700 }, ...input.delta],
            },
            true,
          )).status,
        ).toBe(400)
        const seeded = yield* hub.commit({
          actor: "owner",
          repoId: "demo/repo",
          targetRef: mount.ref,
          baseCommitId: mount.baseCommitId,
          message: "inherited POSIX metadata",
          delta: [
            { op: "mkdir", path: "nested", mode: 0o040700 },
            { ...input.delta[0]!, op: "put", mode: 0o100600 },
          ],
        })
        const current = yield* hub.getSandbox("owner", "fork-box")
        const pinned = yield* hub.saveOverlay({
          actor: "owner",
          sandboxId: "fork-box",
          expectedGeneration: current.generation,
          mounts: current.mounts.map((m) => ({ ...m, baseCommitId: seeded.commitId })),
          overlay: [],
        })
        const candidate = {
          ...input,
          baseCommitId: seeded.commitId,
          expectedGeneration: pinned.generation,
          expectedGitTreeOid: seeded.gitTreeOid,
        }
        for (const mode of [0o100400, 0o100644, 0o100755, 0o104755, 0o102755, 0o101755])
          expect((yield* post({ ...candidate, delta: [{ ...input.delta[0], mode }] }, true)).status).toBe(400)
        const executableTree = computeGitTreeOid(
          [
            {
              path: "nested/native.txt",
              kind: "file",
              mode: 0o100755,
              sha256: input.delta[0]!.sha256,
              size: 17,
            },
          ],
          new Map([["nested/native.txt", hashGitBlob(new TextEncoder().encode("native fork bytes"))]]),
        )
        expect(
          (yield* post(
            {
              ...candidate,
              expectedGitTreeOid: executableTree,
              delta: [{ ...input.delta[0], mode: 0o100755 }],
            },
            true,
          )).status,
        ).toBe(400)
        for (const mode of [0o040500, 0o040755])
          expect(
            (yield* post({ ...candidate, delta: [{ op: "mkdir", path: "nested", mode }] }, true)).status,
          ).toBe(400)
        expect((yield* hub.resolveRef("owner", "demo/repo", mount.ref)).commitId).toBe(seeded.commitId)
        expect((yield* hub.getSandbox("owner", "fork-box")).generation).toBe(pinned.generation)
        const retained = yield* post({ ...candidate, delta: [] }, true)
        expect(retained.status).toBe(201)
        const receipt = yield* Effect.promise(() => retained.json() as Promise<{ commitId: string }>)
        const entries = yield* hub.getTree("owner", "demo/repo", receipt.commitId)
        expect(entries.find((e) => e.path === "nested")!.mode).toBe(0o040700)
        expect(entries.find((e) => e.path === "nested/native.txt")!.mode).toBe(0o100600)
      }),
    ))
  it("allows canonical 0644 to 0755 and back with the exact matching Git tree", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, post, input } = yield* fixture
        const seeded = yield* post(input)
        const initial = yield* Effect.promise(
          () => seeded.json() as Promise<{ commitId: string; sandboxGeneration: number }>,
        )
        let baseCommitId = initial.commitId
        let expectedGeneration = initial.sandboxGeneration
        for (const mode of [0o100755, 0o100644]) {
          const expectedGitTreeOid = computeGitTreeOid(
            [{ path: "nested/native.txt", kind: "file", mode, sha256: input.delta[0]!.sha256, size: 17 }],
            new Map([["nested/native.txt", hashGitBlob(new TextEncoder().encode("native fork bytes"))]]),
          )
          const response = yield* post(
            {
              ...input,
              baseCommitId,
              expectedGeneration,
              expectedGitTreeOid,
              delta: [{ ...input.delta[0], mode }],
            },
            true,
          )
          expect(response.status).toBe(201)
          const receipt = yield* Effect.promise(
            () =>
              response.json() as Promise<{ commitId: string; sandboxGeneration: number; gitTreeOid: string }>,
          )
          expect(receipt.gitTreeOid).toBe(expectedGitTreeOid)
          expect(
            (yield* hub.getTree("owner", "demo/repo", receipt.commitId)).find(
              (e) => e.path === "nested/native.txt",
            )!.mode,
          ).toBe(mode)
          baseCommitId = receipt.commitId
          expectedGeneration = receipt.sandboxGeneration
        }
      }),
    ))
  it("derives delegated write permissions from stored state despite omitted or forged hints", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, call, input, post } = yield* fixture
        const flush = (mounts?: unknown) =>
          call("sandboxes/fork-box/overlay", {
            method: "PUT",
            body: JSON.stringify({ ...(mounts === undefined ? {} : { mounts }), overlay: [] }),
          })
        let state = yield* hub.getSandbox("owner", "fork-box")
        const withoutHints = state.mounts.map(({ writable: _, ...rest }) => rest)
        expect((yield* flush(withoutHints)).status).toBe(200)
        state = yield* hub.getSandbox("owner", "fork-box")
        expect(state.mounts[0]!.writable).toBe(true)
        expect((yield* flush(state.mounts.map((m) => ({ ...m, writable: false })))).status).toBe(200)
        state = yield* hub.getSandbox("owner", "fork-box")
        expect(state.mounts[0]!.writable).toBe(true)
        const metadata = yield* MetadataStore
        yield* metadata.put(
          "sandbox",
          "fork-box",
          JSON.stringify({ ...state, mounts: state.mounts.map((m) => ({ ...m, writable: false })) }),
        )
        for (const mounts of [undefined, withoutHints, state.mounts.map((m) => ({ ...m, writable: true }))]) {
          expect((yield* flush(mounts)).status).toBe(200)
          const frozen = yield* hub.getSandbox("owner", "fork-box")
          expect(frozen.mounts[0]!.writable).toBe(false)
          expect((yield* post({ ...input, expectedGeneration: frozen.generation })).status).toBe(403)
        }
        const frozen = yield* hub.getSandbox("owner", "fork-box")
        const direct = yield* hub.saveOverlay({
          actor: "owner",
          sandboxScope: "fork-box",
          sandboxId: "fork-box",
          overlay: [],
          mounts: frozen.mounts.map((m) => ({ ...m, writable: true })),
        })
        expect(direct.mounts[0]!.writable).toBe(false)
        expect(
          Result.isFailure(
            yield* Effect.result(
              hub.saveOverlay({
                actor: "owner",
                sandboxScope: "fork-box",
                sandboxId: "fork-box",
                overlay: [],
                mounts: frozen.mounts.map((m) => ({ ...m, ref: "main" })),
              }),
            ),
          ),
        ).toBe(true)
      }),
    ))
  it("conflicts on moved or missing fork refs without an optional head precondition", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount, post, input } = yield* fixture
        const metadata = yield* MetadataStore
        const originalRef = yield* metadata.get("ref", `demo/repo:${mount.ref}`)
        const moved = yield* hub.commit({
          actor: "owner",
          repoId: "demo/repo",
          targetRef: mount.ref,
          baseCommitId: mount.baseCommitId,
          message: "legitimate independent writer",
          delta: [],
        })
        expect((yield* post(input)).status).toBe(409)
        expect((yield* hub.resolveRef("owner", "demo/repo", mount.ref)).commitId).toBe(moved.commitId)
        expect((yield* hub.getSandbox("owner", "fork-box")).generation).toBe(input.expectedGeneration)
        yield* metadata.del("ref", `demo/repo:${mount.ref}`)
        expect((yield* post(input)).status).toBe(409)
        expect(yield* metadata.get("ref", `demo/repo:${mount.ref}`)).toBeUndefined()
        yield* metadata.put("ref", `demo/repo:${mount.ref}`, originalRef!)
        const success = yield* post(input)
        expect(success.status).toBe(201)
      }),
    ))
  it("allows only one concurrent base publication and retains the winner proof", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount, post, input } = yield* fixture
        const responses = yield* Effect.all(
          [post({ ...input, message: "one" }), post({ ...input, message: "two" })],
          { concurrency: "unbounded" },
        )
        expect(responses.map((r) => r.status).sort()).toEqual([201, 409])
        const winner = responses.find((r) => r.status === 201)!
        const accepted = yield* Effect.promise(() => winner.json() as Promise<{ commitId: string }>)
        const sbx = yield* hub.getSandbox("owner", "fork-box")
        expect(Object.values(sbx.commitReceipts ?? {})).toEqual([accepted.commitId])
        expect(sbx.mounts[0]!.baseCommitId).toBe(accepted.commitId)
        expect((yield* hub.resolveRef("owner", "demo/repo", mount.ref)).commitId).toBe(accepted.commitId)
        const metadata = yield* MetadataStore
        const commits = yield* metadata.list("commit", "demo/repo:")
        expect(commits).toHaveLength(2) // bootstrap and exactly one accepted commit
      }),
    ))
  it("rejects main, foreign, absent/wrong base, foreign blobs, invalid paths and frozen forks", async () =>
    run(
      kind,
      Effect.gen(function* () {
        const { hub, mount, foreign, post, input } = yield* fixture
        expect((yield* post({ ...input, targetRef: "main" })).status).toBe(403)
        expect((yield* post({ ...input, targetRef: foreign.mounts[0]!.ref })).status).toBe(403)
        expect((yield* post({ ...input, baseCommitId: undefined })).status).toBe(403)
        expect((yield* post({ ...input, expectedGeneration: undefined })).status).toBe(400)
        expect((yield* post({ ...input, baseCommitId: "wrong" })).status).toBe(409)
        const privateBlob = yield* hub.putBlob(
          "owner",
          new TextEncoder().encode("other sandbox"),
          undefined,
          "foreign-box",
        )
        expect((yield* post({ ...input, delta: [{ ...input.delta[0], sha256: privateBlob }] })).status).toBe(
          403,
        )
        expect((yield* post({ ...input, delta: [{ ...input.delta[0], path: "../escape" }] })).status).toBe(
          400,
        )
        const metadata = yield* MetadataStore
        const raw = yield* metadata.get("sandbox", "fork-box")
        const sbx = JSON.parse(raw!)
        yield* metadata.put(
          "sandbox",
          "fork-box",
          JSON.stringify({ ...sbx, mounts: sbx.mounts.map((m: object) => ({ ...m, writable: false })) }),
        )
        expect((yield* post(input)).status).toBe(403)
        expect((yield* hub.resolveRef("owner", "demo/repo", mount.ref)).commitId).toBe(mount.baseCommitId)
      }),
    ))
})
