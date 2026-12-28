/**
 * Publish one directory from a finished machine, never the whole checkout.
 * @since 1.0.0
 */

import { constants, lstatSync } from "node:fs"
import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { openPinnedPath } from "../replay/PinnedFile.ts"

/** One portable path component, excluding hidden state, dependencies and device names.
 * @category verification
 * @since 1.0.0
 */
export const outputName = (name: string): boolean =>
  /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name) && !name.endsWith(".") &&
  !/^(?:node_modules$|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))/i.test(name)

/** An existing tree may be caller data or a stale input, even if ignored by Git.
 * @category verification
 * @since 1.0.0
 */
export const outputAvailable = (checkout: string, root: string): boolean =>
  outputName(root) && lstatSync(join(checkout, root), { throwIfNoEntry: false }) === undefined

// Pin every source component. Never walk a link from a produced or restored tree.
const copyTree = async (source: string, destination: string): Promise<number> => {
  const directory = await openPinnedPath(source, true)
  try {
    await mkdir(destination)
    let files = 0
    for (const name of await readdir(directory.path)) {
      if (!outputName(name)) throw new Error("Unsafe output entry")
      const from = join(directory.path, name)
      const to = join(destination, name)
      const info = await lstat(from, { bigint: true })
      if (info.isDirectory()) {
        files += await copyTree(from, to)
      } else {
        if (!info.isFile()) throw new Error("Unexpected output entry")
        const file = await openPinnedPath(from, false, undefined, info)
        try {
          await copyFile(file.path, to, constants.COPYFILE_EXCL)
          files++
        } finally {
          await file.close()
        }
      }
    }
    return files
  } finally {
    await directory.close()
  }
}

/** Stage on the caller's filesystem so a missing, empty or unsafe output never leaves a partial result.
 * @category verification
 * @since 1.0.0
 */
export const publishOutput = async (kept: string, checkout: string, root: string): Promise<number> => {
  if (!outputAvailable(checkout, root)) throw new Error("Output destination unavailable")
  const machine = await openPinnedPath(kept, true)
  try {
    const stage = await mkdtemp(join(checkout, ".smithers-output-"))
    try {
      const tree = join(stage, root)
      const files = await copyTree(join(machine.path, root), tree)
      if (!files || !outputAvailable(checkout, root)) throw new Error("Missing or conflicting output")
      await rename(tree, join(checkout, root))
      return files
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  } finally {
    await machine.close()
  }
}
