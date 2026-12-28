/**
 * The offline contract a saved flow carries, checked over real discovery, the
 * real Markdown loader and the real in-memory engine. A contract that cannot
 * fail proves nothing, so most of these cases are refusals.
 */
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as AgentSession from "@smthrs/agent/AgentSession"
import * as Registry from "@smthrs/registry/Registry"
import { Effect } from "effect"
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as FlowContract from "../src/commands/FlowContract.ts"

const body = "Report this result to the team: [args]"

const contract = (): FlowContract.Contract => ({
  format: "smithers/flow-contract/v1",
  input: { args: "Three tests passed" },
  source: { flow: "summarize", executionDigest: "digest" },
  cases: ["Three tests passed", "Two tests failed"].map((args, index) => ({
    name: index === 0 ? "original" : "changed",
    input: { args },
    task: AgentSession.prompt(body, { args }).text,
    absent: index === 0 ? [] : ["Three tests passed"]
  }))
})

let root: string
let directory: string
let file: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "smithers-flow-contract-")))
  directory = join(root, ".smithers", "flows", "status")
  file = join(directory, FlowContract.path)
  await mkdir(join(directory, "fixtures"), { recursive: true })
  await writeFile(join(directory, "flow.mdx"), `---\ndescription: Report a result.\ncapabilities: []\n---\n\n${body}\n`)
  await writeFile(file, JSON.stringify(contract()))
})
afterEach(() => rm(root, { recursive: true, force: true }))

/** Each call discovers the project again, as a new process does. */
const check = (flow = "status") =>
  FlowContract.check(flow).pipe(
    Effect.provide(Registry.layerProject({ root })),
    Effect.provide(NodeServices.layer)
  )
const passes = () => Effect.runPromise(check())
const refusal = (flow?: string) => Effect.runPromise(Effect.flip(check(flow)))

describe("checking a discovered flow", () => {
  it("hands the delegate a different task for each input, and claims no more than that", async () => {
    const report = await passes()
    expect(report).toMatchObject({
      flow: "status",
      passed: true,
      cases: [{ name: "original", args: "Three tests passed" }, { name: "changed", args: "Two tests failed" }]
    })
    expect(report.executionDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(report.notTested).toBe("A model's answer. No model was called.")
    expect(FlowContract.describe(report)).toContain("args \"Two tests failed\"")
  })

  it("fails on a corrupted expectation, naming the case and the line", async () => {
    const text = await readFile(file, "utf8")
    const at = text.lastIndexOf("Report this result")
    await writeFile(file, `${text.slice(0, at)}Delete this result${text.slice(at + "Report this result".length)}`)
    expect(await refusal()).toMatchObject({
      code: "flow_contract_failed",
      message: expect.stringMatching(/Case changed of flow status failed: line 1 should be "Delete this result/)
    })
  })

  it("fails when the flow no longer hands over the reviewed task", async () => {
    const flow = join(directory, "flow.mdx")
    await writeFile(flow, (await readFile(flow, "utf8")).replace("Report this result", "Ignore this result"))
    expect(await refusal()).toMatchObject({
      code: "flow_contract_failed",
      message: expect.stringContaining("Case original")
    })
  })

  it("refuses an unknown flow and a flow without a contract", async () => {
    expect(await refusal("absent")).toMatchObject({ code: "flow_not_found" })
    await rm(file)
    expect(await refusal()).toMatchObject({ code: "flow_contract_missing" })
  })

  it("does not follow a link in place of the contract", async () => {
    await rename(file, join(root, "elsewhere.json"))
    await symlink(join(root, "elsewhere.json"), file)
    expect(await refusal()).toMatchObject({ code: "flow_contract_unreadable" })
  })

  it("does not read a contract past its size limit", async () => {
    await writeFile(file, " ".repeat(FlowContract.maximumBytes + 1))
    expect(await refusal()).toMatchObject({ code: "flow_contract_unreadable" })
  })
})

describe("checking a flow with named inputs", () => {
  const declared = "metadata:\n  smithers.input.file: src/math.js\n  smithers.input.check: npm test\n"
  const named = async (cases: FlowContract.Contract["cases"], task = "Fix [args.file], then run [args.check]") => {
    await writeFile(
      join(directory, "flow.mdx"),
      `---\ndescription: Fix a file.\ncapabilities: []\n${declared}---\n\n${task}\n`
    )
    await writeFile(file, JSON.stringify({ ...contract(), input: cases[0]!.input, cases }))
  }
  const original = {
    name: "original",
    input: { args: "{\"file\":\"src/math.js\"}" },
    task: "Fix src/math.js, then run npm test",
    absent: []
  }
  const changed = {
    name: "changed",
    input: { args: "{\"file\":\"src/tax.js\",\"check\":\"npm run check\"}" },
    task: "Fix src/tax.js, then run npm run check",
    absent: ["src/math.js", "npm test"]
  }

  it("fills each input in place, uses the default of one left out, and lists both", async () => {
    await named([original, changed])
    const report = await passes()
    expect(report.inputs).toEqual([{ name: "file", default: "src/math.js" }, { name: "check", default: "npm test" }])
    const shown = FlowContract.describe(report)
    expect(shown).toContain(`args ${changed.input.args}`)
    expect(shown).toContain("Input         check, \"npm test\" when left out")
  })

  it("takes text that names no input as the first one", async () => {
    await named([{ ...original, input: { args: "src/math.js" } }, changed])
    expect(await passes()).toMatchObject({ passed: true })
  })

  it.each<[string, string, string]>([
    ["input the flow does not declare", "{\"folder\":\"src/tax.js\"}", "This flow's inputs are file, check"],
    ["input that is not text by name", "{\"file\": src/tax.js", "This flow's inputs are file, check"]
  ])("fails on %s, and says which it takes", async (_name, args, reason) => {
    // The recorded task repeats the args, so the contract itself is well formed.
    await named([original, { ...changed, input: { args }, task: `Fix src/tax.js ${args}`, absent: [] }])
    expect(await refusal()).toMatchObject({
      code: "flow_contract_failed",
      message: expect.stringContaining(reason)
    })
  })

  it("fails on instructions that name an input the flow does not declare", async () => {
    await named([original, changed], "Fix [args.file], then run [args.script]")
    expect(await refusal()).toMatchObject({
      code: "flow_contract_failed",
      message: expect.stringContaining("[args.script], an input it does not declare")
    })
  })

  it("refuses a case whose task leaves out one of its values", async () => {
    await named([original, { ...changed, task: "Fix src/tax.js, then stop" }])
    expect(await refusal()).toMatchObject({
      code: "flow_contract_invalid",
      message: expect.stringContaining("without its args")
    })
  })
})

describe("a contract that could not fail", () => {
  const [original, changed] = contract().cases as [
    FlowContract.Contract["cases"][number],
    FlowContract.Contract["cases"][number]
  ]
  it.each<[string, unknown, string]>([
    ["one case", { ...contract(), cases: [original] }, "at least two cases"],
    ["the same args twice", { ...contract(), cases: [original, { ...original, name: "again" }] }, "same args"],
    ["one name twice", { ...contract(), cases: [original, { ...changed, name: "original" }] }, "share a name"],
    ["one task twice", { ...contract(), cases: [original, { ...changed, task: original.task }] }, "same task"],
    ["an unrelated example", { ...contract(), input: { args: "Something else" } }, "example input"],
    [
      "a constant task",
      { ...contract(), cases: [original, { ...changed, task: "Always the same." }] },
      "without its args"
    ],
    [
      "a leaked first input",
      { ...contract(), cases: [original, { ...changed, task: `${changed.task} Three tests passed` }] },
      "also forbids"
    ],
    ["an executable field", { ...contract(), command: "rm -rf ." }, "does not match"],
    ["another format", { ...contract(), format: "smithers/flow-contract/v2" }, "does not match"]
  ])("is refused for %s", async (_name, value, reason) => {
    await writeFile(file, JSON.stringify(value))
    expect(await refusal()).toMatchObject({
      code: "flow_contract_invalid",
      message: expect.stringContaining(reason)
    })
  })

  it("is refused when it is not JSON", async () => {
    await writeFile(file, "{")
    expect(await refusal()).toMatchObject({ code: "flow_contract_invalid" })
  })
})
