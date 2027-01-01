import { cpSync } from "node:fs"
import { delimiter, join } from "node:path"

// Node walks the parent directories of the npm launcher. A sibling suite
// adds its own tool directory under .flows/tmp during replay, changing the
// link count npm observed. Keep the runner's tool order, links and refusals
// in the case's own scratch directory. Leave all other PATH entries alone.
export const replayPath = (path: string, parent: string): string =>
  path.split(delimiter).map((entry, index) => {
    if (!/\/\.flows\/tmp\/(?:path|undeclared)-[a-f0-9]{16}$/.test(entry)) return entry
    const copy = join(parent, String(index))
    cpSync(entry, copy, { recursive: true, verbatimSymlinks: true })
    return copy
  }).join(delimiter)
