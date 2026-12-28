import { existsSync, readdirSync, readFileSync } from "node:fs"
import { expect, test } from "vitest"
import * as Rpc from "../src/index.ts"
import * as UiInstruction from "../src/UiInstruction.ts"

const offRoot = new Set(["index", "FormInstructions"])

test("the root exports every source module as a namespace of the same name", () => {
  const modules = readdirSync(new URL("../src/", import.meta.url))
    .filter((name) => name.endsWith(".ts"))
    .map((name) => name.slice(0, -".ts".length))
    .filter((name) => !offRoot.has(name))
  expect(Object.keys(Rpc).sort()).toEqual(modules.sort())
  expect(Rpc.UiInstruction).toBe(UiInstruction)
})

test("the listed subpaths resolve, and no other module can be imported past the root", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    readonly exports: Readonly<Record<string, unknown>>
  }
  const modules = Object.keys(manifest.exports)
    .filter((path) => path !== "." && path !== "./package.json" && !path.includes("*"))
    .map((path) => path.slice("./".length))
  expect(modules.length).toBeGreaterThan(0)
  for (const name of modules) {
    expect(existsSync(new URL(`../src/${name}.ts`, import.meta.url)), name).toBe(true)
    expect(import.meta.resolve(`@smthrs/rpc/${name}`)).toBe(new URL(`../src/${name}.ts`, import.meta.url).href)
  }
  for (const name of ["TodoCard", "FormInstructions", "internal/secretFields", "internal/textPrefix"]) {
    expect(() => import.meta.resolve(`@smthrs/rpc/${name}`), name).toThrow()
  }
})

test("the form fields reach the root through UiInstruction", () => {
  expect(Rpc.UiInstruction.FORM_INSTRUCTION_FIELDS["branch"]).toEqual(["name"])
})

test("the root exposes contracts without retired host implementations", () => {
  for (
    const module of [
      "BrowserFetch",
      "ApplicationTarget",
      "ApplicationAuth",
      "AppEntry",
      "AppBootstrap",
      "CloudTunnel",
      "AgentApiRoutes",
      "BillingPlans"
    ]
  ) expect(Rpc).not.toHaveProperty(module)
})

test("TODO creation has one schema, distinct from scratch adoption", () => {
  expect(Rpc.CardAction).not.toHaveProperty("TodoNewInputSchema")
  expect(Rpc.TodoCommands.TodoNewInputSchema.parse({ text: "  ", before: 3 })).toEqual({ text: "  ", before: 3 })
  expect(Rpc.CardAction.BranchAddToStackInputSchema.parse({ text: "  Adopt  ", after: 3 }))
    .toEqual({ text: "Adopt", after: 3 })
  expect(Rpc.CardAction.BranchAddToStackInputSchema.safeParse({ text: "  " }).success).toBe(false)
})

// Modules without consumers are not part of the shared contract surface.
test.each([
  "RepositorySubjectPath",
  "TargetGraphCli",
  "UpstreamProse",
  "SettingsCard",
  "TimelineCard",
  "TerminalCard"
])("the root omits the unused %s contract", (module) => {
  expect(Rpc).not.toHaveProperty(module)
})

test("target cards retain their node schema without retired graph operations", () => {
  expect(Object.keys(Rpc.TargetGraph)).toEqual(["GraphNodeSchema"])
})

test("the contract package does not install the retired live-document runtime", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  expect(pkg.dependencies).not.toHaveProperty("yjs")
})

test("the retired live-document fixture corpus is absent", () => {
  expect(existsSync(new URL("../testdata/live-doc/", import.meta.url))).toBe(false)
})
