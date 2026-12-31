import { expect, it } from "@effect/vitest"
import * as ArtifactStore from "@smthrs/artifacts/ArtifactStore"
import { Effect, FileSystem, Path, PlatformError } from "effect"
import * as BunHost from "../src/BunHost.ts"

it.effect("round-trips artifacts with explicit best-effort durability through BunHost", () =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectoryScoped()
    const store = ArtifactStore.makeFileSystem(fs, yield* Path.Path, { directory, durability: "best-effort" })
    const bytes = new TextEncoder().encode("bun digest")
    const digest = yield* store.put(bytes)
    expect(Array.from(yield* store.get(digest))).toEqual(Array.from(bytes))
    expect(yield* store.has(digest)).toBe(true)
    expect(yield* store.put(bytes)).toBe(digest)
    expect(Array.from(yield* store.get(digest))).toEqual(Array.from(bytes))
  }).pipe(Effect.scoped, Effect.provide(BunHost.layer)))

it.effect("preserves required durability by default through BunHost", () =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectoryScoped()
    const store = ArtifactStore.makeFileSystem(fs, yield* Path.Path, { directory })
    const bytes = new TextEncoder().encode("bun required digest")
    // The host can sync a writable payload on Windows. A read-only
    // directory handle follows the store's separate directory policy.
    const digest = yield* store.put(bytes)
    expect(Array.from(yield* store.get(digest))).toEqual(Array.from(bytes))
    expect(yield* store.put(bytes)).toBe(digest)

    // Refuse only the new payload's sync on a fresh store. Keep the real
    // descriptor, writes and cleanup so publication without a flush fails.
    const denied = PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "FileSystem",
      method: "sync",
      syscall: "fsync",
      cause: { code: "EPERM" }
    })
    const refusing: FileSystem.FileSystem = {
      ...fs,
      open: (path, options) =>
        fs.open(path, options).pipe(Effect.map((file) =>
          options?.flag === "wx" && path.includes(".tmp-")
            ? Object.create(file, { sync: { value: Effect.fail(denied) } }) as FileSystem.File
            : file
        ))
    }
    const second = ArtifactStore.makeFileSystem(refusing, yield* Path.Path, {
      directory: yield* fs.makeTempDirectoryScoped()
    })
    const refusal = yield* Effect.flip(second.put(bytes))
    expect(refusal).toBeInstanceOf(ArtifactStore.ArtifactStoreError)
    expect(refusal.code).toBe("unavailable")
    expect(refusal.cause).toBeInstanceOf(PlatformError.PlatformError)
    expect(refusal.cause).toBe(denied)
    expect((refusal.cause as PlatformError.PlatformError).reason).toMatchObject({
      module: "FileSystem",
      method: "sync",
      syscall: "fsync",
      cause: { code: "EPERM" }
    })
    expect(yield* second.has(digest)).toBe(false)
  }).pipe(Effect.scoped, Effect.provide(BunHost.layer)))

it("exports containment and liveness surfaces", () => {
  expect(BunHost.ProcessReaper.layer).toBeTypeOf("function")
  expect(BunHost.HostLiveness.isAlive).toBeTypeOf("function")
})
