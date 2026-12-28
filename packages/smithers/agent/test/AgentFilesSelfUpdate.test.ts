import * as SchemaIssue from "effect/SchemaIssue"
import { assert, describe, it } from "vitest"
import * as AgentFiles from "../src/AgentFiles.vibe"

const job = (name: string, output: string, reads: ReadonlyArray<string>) =>
  AgentFiles.make({
    name,
    reads,
    writes: [output],
    prompt: `Write ${output}`,
    system: [],
    seat: "test:model"
  })

const lane = (name: string, shared: ReadonlyArray<string>, inputs: ReadonlyArray<string> = []) => ({
  docs: job(`${name}/Docs`, `docs/${name}.md`, []),
  tests: job(`${name}/Tests`, `test/${name}.test.ts`, [`docs/${name}.md`, ...shared]),
  implementation: job(`${name}/Implementation`, `src/${name}.ts`, [`test/${name}.test.ts`, ...shared, ...inputs])
})

const contract = ["src/contract.ts"]
const pipeline = (secondInputs: ReadonlyArray<string>) =>
  AgentFiles.pipeline(
    lane("contract", []),
    [lane("first", contract), lane("second", contract, secondInputs)],
    lane("app", contract, ["src/first.ts", "src/second.ts"])
  )

describe("AgentFiles.pipeline inputs", () => {
  it("lets a job update a file it reads", () => {
    assert.doesNotThrow(() => pipeline(["src/second.ts"]))
  })

  it("still refuses a sibling feature's output", () => {
    try {
      pipeline(["src/first.ts"])
    } catch (error) {
      if (!(error instanceof Error && SchemaIssue.isIssue(error.cause))) throw error
      assert.include(SchemaIssue.makeFormatterDefault()(error.cause), "Undeclared upstream dependency")
      return
    }
    assert.fail("A feature cannot wait on a sibling lane")
  })
})
