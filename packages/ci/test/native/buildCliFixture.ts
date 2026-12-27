import { execFile } from "node:child_process"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { afterAll, beforeAll } from "vitest"
import { ownFiles as filesFor } from "./own.ts"
import { temporary } from "./repo.ts"

/**
 * Stage this revision's release launcher once per suite. Only the executable
 * is shared. Each commit still installs its own tools and each replay keeps
 * its own homes and target caches. Other suites exercise the source launcher.
 */
export const buildCliFixture = () => {
  const stage = temporary("replay-cli")
  const smthrs = join(stage, "cli/bin/smithers.mjs")
  afterAll(() => rmSync(stage, { recursive: true, force: true }))
  beforeAll(async () => {
    const script = fileURLToPath(new URL("./stageBuildCli.mjs", import.meta.url))
    await promisify(execFile)(process.execPath, [script, stage])
  }, 120_000)
  return { smthrs, ownFiles: () => filesFor(smthrs) }
}
