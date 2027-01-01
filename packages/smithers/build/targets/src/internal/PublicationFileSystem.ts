/**
 * Optional Effect filesystem for atomic publication. Callers default to real file
 * descriptors; Effect hosts can supply failure-producing implementations.
 * @since 1.0.0
 */

import * as AtomicFileSystem from "@smthrs/platform-node/AtomicFileSystem"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type * as Fs from "node:fs/promises"

/** Optional host filesystem capability; undefined selects native file publication.
 * @since 1.0.0
 * @private
 */
export const PublicationFileSystem = Context.Reference<typeof Fs | undefined>(
  "@smthrs/targets/internal/PublicationFileSystem",
  { defaultValue: () => undefined }
)

/**
 * POSIX can chmod the descriptor we inspected. Windows requires a new handle
 * with attribute access. The host rechecks the exact identity before writing.
 * @private
 * @since 1.0.0
 */
export const restoreDirectoryMode = async (
  root: string,
  path: string,
  handle: Fs.FileHandle,
  mode: number,
  signal: AbortSignal | undefined,
  platform = process.platform,
  restore = AtomicFileSystem.restoreWindowsDirectoryMode
): Promise<void> => {
  if (platform !== "win32") return handle.chmod(mode)
  const info = await handle.stat({ bigint: true })
  await Effect.runPromise(restore(root, path, `${info.dev}:${info.ino}`, mode), { signal })
}
