/**
 * Copy the finished checkout for a CI step that runs after the build.
 *
 * @since 1.0.0
 */

import * as NodeFs from "node:fs"
import * as Fs from "node:fs/promises"
import { setImmediate as yieldTurn } from "node:timers/promises"

const metadata = { verbatimSymlinks: true, preserveTimestamps: true }

/**
 * Let the asynchronous tree walk own directory creation, final directory modes
 * and times, links and unsupported entries. For a small regular file, finish
 * the copy in the visit itself instead of queuing each stat, copy, utimes and
 * chmod separately. Return false only after the independent copy succeeded.
 * Larger transfers stay on the worker pool. Yield to cancellation and
 * timers between small copies once the current turn has spent 8 ms.
 *
 * @category lifecycle
 * @since 1.0.0
 */
export const copy = (tree: string, directory: string): Promise<void> => {
  let nextYield = performance.now() + 8
  return Fs.cp(tree, directory, {
    ...metadata,
    recursive: true,
    filter: async (source, destination) => {
      if (performance.now() >= nextYield) {
        await yieldTurn()
        nextYield = performance.now() + 8
      }
      const entry = NodeFs.lstatSync(source)
      if (!entry.isFile() || entry.size > 64 * 1024) return true
      NodeFs.cpSync(source, destination, metadata)
      return false
    }
  })
}
