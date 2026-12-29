import { expect } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type * as FileSystem from "effect/FileSystem"
import { assertPrivateWindowsPaths } from "../../../../repo-targets/test-utils/windows-access.mjs"

/** Check the published entries themselves, including inherited access on Windows. */
export const expectAccess = (fs: FileSystem.FileSystem, modes: ReadonlyMap<string, number>) =>
  Effect.gen(function*() {
    if (process.platform === "win32") {
      assertPrivateWindowsPaths([...modes.keys()])
    } else {
      for (const [path, mode] of modes) expect((yield* fs.stat(path)).mode & 0o777, path).toBe(mode)
    }
  })
