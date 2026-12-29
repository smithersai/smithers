/** Keep compiled JS separate from the session, tool results and check cache. */
import { lstatSync, mkdirSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const privateDirectory = (root: string): string | undefined => {
  const uid = process.getuid?.()
  if (uid === undefined) return undefined
  const path = join(root, "smthrs-tui-compile-" + uid)
  try {
    mkdirSync(path, { mode: 0o700 })
    return path
  } catch {
    // Never repair or remove an existing directory in shared temporary storage.
    try {
      const info = lstatSync(path)
      if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0) return undefined
      // Leave cleanup to the OS. Avoid adding files indefinitely across upgrades.
      if (readdirSync(path, { recursive: true }).length < 8192) return path
    } catch {
      return undefined
    }
  }
  return undefined
}

export const enable = async () => {
  if (process.versions.bun || process.env.NODE_DISABLE_COMPILE_CACHE || process.env.NODE_COMPILE_CACHE) return
  const directory = privateDirectory(tmpdir())
  if (directory !== undefined) {
    const { enableCompileCache } = await import("node:module")
    enableCompileCache?.(directory)
  }
}
