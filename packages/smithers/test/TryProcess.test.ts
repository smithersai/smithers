/** The real executable on a machine with an empty home, no tools on PATH and no account. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, expect, it } from "vitest"
import { spawnNodeSync } from "./support/node-child.ts"

const bin = fileURLToPath(new URL("../bin/smithers.mjs", import.meta.url))

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it("passes with an empty home and leaves the project, the home and the temporary directory as they were", () => {
  const root = mkdtempSync(join(tmpdir(), "smthrs-try-process-"))
  roots.push(root)
  const [project, home, scratch, tools] = ["project", "home", "scratch", "tools"].map((name) => join(root, name))
  for (const directory of [project!, home!, scratch!, tools!]) mkdirSync(directory)
  // The exercise's own file names, so writing to the wrong directory would show.
  writeFileSync(join(project!, "cart.mjs"), "mine\n")
  writeFileSync(join(project!, "check.mjs"), "mine too\n")

  const result = spawnNodeSync([bin, "try", "--json"], {
    cwd: project!,
    encoding: "utf8",
    timeout: 110_000,
    env: { HOME: home!, XDG_CONFIG_HOME: join(home!, "config"), PATH: tools!, TMPDIR: scratch! }
  })

  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "passed", modelUsed: false })
  expect(readdirSync(project!).sort()).toEqual(["cart.mjs", "check.mjs"])
  expect(readFileSync(join(project!, "cart.mjs"), "utf8")).toBe("mine\n")
  expect(readFileSync(join(project!, "check.mjs"), "utf8")).toBe("mine too\n")
  expect(readdirSync(scratch!).filter((name) => name.startsWith("smthrs-try-"))).toEqual([])
  expect(readdirSync(home!)).toEqual([])
}, 120_000)
