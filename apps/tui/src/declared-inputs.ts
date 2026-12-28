/** Bounded observations of local files a shell call actually names in its read declaration. */
import * as Redaction from "@smthrs/journal/Redaction"
import type * as Bash from "@smthrs/std/Bash"
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"

const limit = 128 * 1024
const digest = async (root: string, path: string): Promise<string | undefined> => {
  try {
    const full = resolve(root, path)
    if (await realpath(full) !== full) return undefined
    const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > limit) return undefined
      const bytes = Buffer.alloc(stat.size + 1)
      if ((await file.read(bytes)).bytesRead !== stat.size) return undefined
      return createHash("sha256").update(bytes.subarray(0, stat.size)).digest("hex")
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}

export interface Observation {
  readonly path: string
  readonly changed: boolean
}

/** Keep only the comparison. Neither file contents nor their hashes enter the journal. */
export const begin = async (cwd: string, input: Bash.Input) => {
  if (input.mode !== "hermetic" || input.container !== undefined || !input.reads.length || input.reads.length > 16) {
    return undefined
  }
  const root = await realpath(cwd).catch(() => undefined)
  if (root === undefined) return undefined
  const paths = new Set<string>()
  for (const read of input.reads) {
    const path = relative(cwd, resolve(cwd, input.cwd ?? ".", read))
    if (
      path === "" || isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`) ||
      /[*?[\]{}\p{C}]/u.test(path) || Redaction.redactDiagnostic(path) !== path
    ) continue
    paths.add(path)
  }
  const before = await Promise.all([...paths].map(async (path) => ({ path, digest: await digest(root, path) })))
  return async (): Promise<ReadonlyArray<Observation>> => {
    const observed: Array<Observation> = []
    for (const file of before) {
      if (file.digest === undefined) continue
      const after = await digest(root, file.path)
      // Losing a previously measured input also invalidates the observation.
      observed.push({ path: file.path, changed: after !== file.digest })
    }
    return observed
  }
}
