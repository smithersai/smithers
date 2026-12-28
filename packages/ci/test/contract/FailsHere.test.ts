import { describe, expect, it } from "vitest"
import { ci, type Inventory, type Job, withoutFailedHere } from "../../src/contract/Inventory.vibe"

const job = (id: string, needs: ReadonlyArray<string> = [], fields: Partial<Job> = {}): Job => ({
  id,
  source: "justfile",
  file: "Justfile",
  name: id,
  needs,
  triggers: [],
  matrix: [],
  steps: [{ id: `${id}-1`, command: `echo ${id}`, cwd: "", env: {}, secrets: [] }],
  unsupported: [],
  ...fields
})

const group = (needs: ReadonlyArray<string>): Job => job("ci", needs, { steps: [] })

const blocked: Partial<Job> = { unsupported: [{ feature: "secret", detail: "the job receives TOKEN" }] }

/** The ids `ci` keeps once the `failed` jobs have failed on this machine. */
const keptOf = (jobs: ReadonlyArray<Job>, failed = ["build"]): ReadonlyArray<string> => {
  const inventory: Inventory = { version: 1, repository: "example", commit: "HEAD", toolchains: [], jobs }
  return ci(withoutFailedHere(inventory, failed.map((id) => ({ job: id, reason: "x" })))).jobs.map((entry) => entry.id)
}

describe("a recipe that failed on this machine", () => {
  const recipes = [job("build"), job("test", ["build"]), job("lint"), group(["test", "lint"])]

  it("leaves out what needs it and keeps independent recipes", () => {
    expect(keptOf(recipes)).toEqual(["lint"])
  })

  it("keeps independent recipes of a root entry that stands in for a blocked workflow", () => {
    const workflow = job("workflow", [], {
      source: "github-actions",
      file: ".github/workflows/test.yml",
      triggers: ["push"],
      unsupported: [{ feature: "services", detail: "postgres" }]
    })
    expect(keptOf([workflow, ...recipes])).toEqual(["lint"])
  })

  it("keeps later recipes blocked by a recipe left out for another reason", () => {
    const inOrder = [job("build", [], blocked), job("test", ["build"]), job("lint"), group(["test", "lint"])]
    expect(keptOf(inOrder, [])).toEqual([])
  })

  it("makes later recipes wait for the recipe before the one that failed", () => {
    const recipesAfter = (deploy: Job) => [
      deploy,
      job("build"),
      job("test", ["build"]),
      job("lint"),
      group(["deploy", "test", "lint"])
    ]
    expect(keptOf(recipesAfter(job("deploy")))).toEqual(["deploy", "lint"])
    expect(keptOf(recipesAfter(job("deploy", [], blocked)))).toEqual([])
  })
})
