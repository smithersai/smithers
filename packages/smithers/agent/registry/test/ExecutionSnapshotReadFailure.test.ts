import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import type * as ArtifactStore from "@smthrs/artifacts/ArtifactStore"
import * as Digest from "@smthrs/core/Digest"
import { Effect, Layer, Option, Stream } from "effect"
import * as EffectDigest from "effect/crypto/Digest"
import * as FileSystem from "effect/FileSystem"
import * as PlatformError from "effect/PlatformError"
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as Descriptor from "../src/Descriptor.ts"
import type { Executable } from "../src/Executable.ts"
import * as ExecutionSnapshot from "../src/ExecutionSnapshot.ts"

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer)
const denied = PlatformError.systemError({
  _tag: "PermissionDenied",
  module: "FileSystem",
  method: "read"
})

let root = ""
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "registry-snapshot-")))
  await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")
})
afterEach(() => rm(root, { recursive: true, force: true }))

/** Pins one flow in an in-memory store; `state.blocked` denies reads of files directly under the root. */
const pinned = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const state = { blocked: false }
  const isDenied = (file: string) => state.blocked && dirname(file) === root && basename(file) !== ".flows"
  const guard = <A, R>(file: string, effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
    isDenied(file) ? Effect.fail(denied) : effect
  const guarded = FileSystem.FileSystem.of({
    ...fs,
    access: (file, options) => guard(file, fs.access(file, options)),
    exists: (file) => guard(file, fs.exists(file)),
    open: (file, options) => guard(file, fs.open(file, options)),
    readDirectory: (file, options) => guard(file, fs.readDirectory(file, options)),
    readFile: (file) => guard(file, fs.readFile(file)),
    readFileString: (file, encoding) => guard(file, fs.readFileString(file, encoding)),
    realPath: (file) => guard(file, fs.realPath(file)),
    stat: (file) => guard(file, fs.stat(file)),
    stream: (file, options) => isDenied(file) ? Stream.fail(denied) : fs.stream(file, options)
  })
  const blobs = new Map<string, Uint8Array>()
  const store = {
    put: (bytes: Uint8Array) =>
      Effect.sync(() => {
        const digest = Digest.digest(bytes)
        blobs.set(digest, bytes.slice())
        return digest
      }),
    get: (digest: string) => Effect.sync(() => blobs.get(digest)!)
  } as unknown as ArtifactStore.Service
  const snapshots = yield* ExecutionSnapshot.makeFileSystem({ root, store }).pipe(
    Effect.provideService(FileSystem.FileSystem, guarded),
    // The in-memory store never hashes through this service.
    Effect.provideService(EffectDigest.Digest, {} as never)
  )
  const entry = join(root, "flows", "review", "flow.mdx")
  const text = "Check the diff.\n"
  const bytes = new TextEncoder().encode(text)
  const descriptor = new Descriptor.FlowDescriptor({
    name: "review",
    description: "Review a change.",
    body: new Descriptor.BodyRefMarkdown({
      path: entry,
      baseDirectory: dirname(entry),
      contentDigest: Digest.digest(bytes)
    }),
    input: new Descriptor.SchemaRefMarkdownArgs({}),
    output: new Descriptor.SchemaRefMarkdownOutput({}),
    model: Option.none(),
    flows: [],
    capabilities: [],
    effects: { reads: [], writes: [], mode: "hermetic", onConflict: "serialize", tier: "sealed" },
    placement: Option.none(),
    modelInvocable: true,
    path: entry,
    frontmatter: {},
    provenance: new Descriptor.Provenance({ source: "project", root })
  })
  const source = { entry, bytes, modules: new Map([[entry, { bytes, source: text, links: [] }]]) }
  yield* snapshots.pin({ descriptor, source } as unknown as Executable)
  return { blobs, digest: Descriptor.executionDigest(descriptor)!, snapshots, state }
})

describe("execution snapshot read failures", () => {
  it("reports an unreadable lockfile as unavailable", () =>
    Effect.runPromise(
      Effect.gen(function*() {
        const { digest, snapshots, state } = yield* pinned
        state.blocked = true
        expect((yield* Effect.flip(snapshots.restore(digest))).code).toBe("unavailable")
        expect((yield* Effect.flip(snapshots.descriptor(digest))).code).toBe("unavailable")
        state.blocked = false
        expect((yield* snapshots.restore(digest)).descriptor.name).toBe("review")
      }).pipe(Effect.provide(platform))
    ))

  it("keeps a malformed manifest corrupt", () =>
    Effect.runPromise(
      Effect.gen(function*() {
        const { blobs, digest, snapshots } = yield* pinned
        const file = join(root, ".flows", "executions", `${digest}.json`)
        const index = yield* Effect.promise(() => readFile(file, "utf8"))
        blobs.set(JSON.parse(index) as string, new TextEncoder().encode("{"))
        expect((yield* Effect.flip(snapshots.restore(digest))).code).toBe("corrupt")
      }).pipe(Effect.provide(platform))
    ))
})
