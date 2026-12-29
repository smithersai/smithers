import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { FileSystem as Confined } from "@smthrs/kernel"
import { Effect, FileSystem, Layer } from "effect"
import { join } from "node:path"
import * as BunHost from "../../src/BunHost.ts"
import { windows } from "./windows.ts"

/** The raw adapter on POSIX; on Windows, the host whose native helper backs a confined view. */
export const replacementHost = windows ? BunHost.layer : Layer.merge(BunHost.layer, NodeFileSystem.layer)

/**
 * A private view of `directory` on which a replacement can be durable, and the name that addresses `file` in it.
 *
 * Raw Windows refuses the file barrier, so a raw replacement must fail there; `replacement.test.vibe` pins that
 * refusal. Windows instead uses the confined view, whose helper flushes every write and rename.
 */
export const replacementView = (directory: string, file: string) =>
  Effect.gen(function*() {
    const host = yield* FileSystem.FileSystem
    const fs: FileSystem.FileSystem = windows
      ? yield* Effect.orDie(Confined.confined(host, directory))
      : { ...host }
    return { fs, name: windows ? file : join(directory, file) }
  })
