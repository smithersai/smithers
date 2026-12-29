import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as Path from "@smthrs/kernel/Path"
import { Effect, FileSystem, PlatformError } from "effect"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as nodePath from "node:path"
import { expect, it } from "vitest"
import * as ApplyPatch from "../src/ApplyPatch.ts"

it.each(
  [
    ["Busy", "command_failed"],
    ["NotFound", "not_found"]
  ] as const
)("reports a %s removal as %s", async (tag, code) => {
  const directory = mkdtempSync(nodePath.join(tmpdir(), "std-delete-"))
  const target = nodePath.join(directory, "a.txt")
  writeFileSync(target, "a\n")
  try {
    const program = Effect.gen(function*() {
      const real = yield* FileSystem.FileSystem
      const stubbed: FileSystem.FileSystem = {
        ...real,
        remove: (path, options) =>
          path === target
            ? Effect.fail(PlatformError.systemError({
              _tag: tag,
              module: "FileSystem",
              method: "remove",
              pathOrDescriptor: path
            }))
            : real.remove(path, options)
      }
      return yield* ApplyPatch.run({
        input: `*** Begin Patch\n*** Delete File: ${target}\n*** End Patch`
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, stubbed),
        Effect.provideService(Path.Path, nodePath as never),
        Effect.flip
      )
    })
    expect((await Effect.runPromise(program.pipe(Effect.provide(NodeFileSystem.layer)))).code).toBe(code)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
