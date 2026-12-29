/** `docs/guides/embed-the-command-tree.md`: every printed program runs, in a project that depends on `@smthrs/cli`. */
import { mkdirSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, describe, expect, it } from "vitest"
import { packageVersion } from "../src/Version.ts"
import { makeProject, readPage } from "./support/guide.ts"

const guide = readPage("guides/embed-the-command-tree.md")
const packageRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "")
const project = makeProject()
afterAll(project.remove)

// What `npm install @smthrs/cli effect` leaves, with this checkout in place of the published package.
const scope = join(project.root, "node_modules/@smthrs")
mkdirSync(scope, { recursive: true })
symlinkSync(packageRoot, join(scope, "cli"))
symlinkSync(
  dirname(createRequire(join(packageRoot, "package.json")).resolve("effect/package.json")),
  join(project.root, "node_modules/effect")
)
project.write("package.json", JSON.stringify({ name: "host", type: "module" }))
const register = import.meta.resolve("vibelang/register")

/** Runs one printed block followed by the lines that observe it. */
const program = async (heading: string, observe: string, args = "", environment: Record<string, string> = {}) => {
  project.write("host.ts", `${guide.section(heading).blocks("ts")[0]!}\n${observe}\n`)
  const ran = await project.bash(`exec node --no-warnings --import "${register}" host.ts ${args}`, environment)
  expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0)
  return ran
}
const json = async (...args: Parameters<typeof program>) =>
  JSON.parse((await program(...args)).stdout.trim().split("\n").at(-1)!)

describe("embed the command tree", () => {
  it("runs the whole executable", async () => {
    const heading = "## The whole executable in nine lines"
    const version = await program(heading, "await Effect.runPromise(main)", "--version")
    expect(version.stdout).toContain(packageVersion)
  }, 120_000)

  it("builds the configuration without starting anything, from flags and then the environment", async () => {
    const observe = `
const read = (args: Array<string>, env: Record<string, string>) => {
  try { return NodeControl.makeConfig(args, env, process.cwd()) } catch (error) { return { tag: (error as any)._tag, message: (error as Error).message } }
}
console.log(JSON.stringify([
  config.remote,
  (read([], { SMITHERS_REMOTE: "http://127.0.0.1:4000" }) as any).remote,
  (read(["--remote", "http://127.0.0.1:5000"], { SMITHERS_REMOTE: "http://127.0.0.1:4000" }) as any).remote,
  read(["--remote", "not a url"], {}),
  read(["--mcp-config", "/nonexistent/mcp.json"], {})
]))`
    const [flag, environment, both, url, file] = await json("## The whole executable in nine lines", observe)
    expect([flag, environment, both].map((value) => new URL(value).port)).toEqual(["3000", "4000", "5000"])
    expect(url).toMatchObject({ tag: "/cli/UsageError", message: expect.stringContaining("--remote") })
    expect(file).toMatchObject({ tag: "/cli/UsageError", message: expect.stringContaining("--mcp-config") })
  }, 120_000)

  it("turns the ambient configuration into a layer, or a typed failure", async () => {
    const observe = `
const result = await Effect.runPromise(Effect.result(configured))
console.log(JSON.stringify(result._tag === "Success" ? "layer" : (result.failure as any)._tag))`
    expect(await json("## Build the configuration first", observe)).toBe("layer")
    expect(await json("## Build the configuration first", observe, "", { SMITHERS_REMOTE: "not a url" })).toBe(
      "/cli/UsageError"
    )
  }, 120_000)

  it("builds Control from a supplied registry and engine", async () => {
    const observe = `
import { Control } from "@smthrs/cli"
import { Effect } from "effect"
const built = await Effect.runPromise(Effect.scoped(Effect.as(Effect.context<never>().pipe(Effect.provide(control)), "built") as any))
console.log(JSON.stringify([built, typeof NodeControl.layerExecutor, typeof Application.layer, typeof Application.engineMemory]))`
    const [built, ...rest] = await json(
      "## Swapping a piece",
      observe.replace("import { Control } from \"@smthrs/cli\"\n", "")
    )
    expect(built).toBe("built")
    expect(rest).toEqual(["function", "function", expect.stringMatching(/function|object/)])
  }, 120_000)

  it("renders a document, and only the Node layer sets the process status", async () => {
    const observe = `
import * as NodeControl from "@smthrs/cli/NodeControl"
const parked = { _tag: "Terminal", receiptId: "r", runId: "run-1", status: "failed" }
const show = (value: unknown) => Effect.flatMap(Output.Output, (output) => output.render(value, "json"))
const plain = await Effect.runPromise(rendered.pipe(Effect.provide(Output.layer)))
const failed = await Effect.runPromise(show(parked).pipe(Effect.provide(Output.layer)))
const before = process.exitCode ?? 0
const wrapped = await Effect.runPromise(show(Output.renderValue(parked)).pipe(Effect.provide(Output.layer)))
await Effect.runPromise(show(parked).pipe(Effect.provide(NodeControl.layerOutput)))
const after = process.exitCode
process.exitCode = 0
console.log(JSON.stringify({ text: plain.text, failed: failed.exitCode, wrapped: wrapped.exitCode, before, after }))`
    expect(await json("## Owning the exit status", observe)).toEqual({
      text: "{\"runId\":\"run-1\"}",
      failed: 1,
      wrapped: 0,
      before: 0,
      after: 1
    })
  }, 120_000)

  it("prints plain lines when the session is not a terminal", async () => {
    const ran = await program("## Owning the terminal", "await Effect.runPromise(greet)")
    expect(`${ran.stdout}${ran.stderr}`).toContain("ready")
    expect(`${ran.stdout}${ran.stderr}`).toContain("done")
    expect(`${ran.stdout}${ran.stderr}`).not.toContain("\u001b[")
  }, 120_000)

  it("reads the surface as data", async () => {
    const observe =
      "console.log(JSON.stringify({ shipped, removed, reserved, own: Unsupported.isReservedFlow(\"triage\") }))"
    const { own, removed, reserved, shipped } = await json("## Reading the surface as data", observe)
    expect(shipped).toEqual(expect.arrayContaining(["run", "serve", "doctor"]))
    const every = (await project.bash("smthrs --llms")).stdout
    for (const group of ["flow", "runs"]) {
      expect(shipped).not.toContain(group)
      expect(every).toMatch(new RegExp(`smthrs ${group} \\w+`))
    }
    expect(removed.length).toBeGreaterThan(0)
    expect(shipped.filter((name: string) => removed.includes(name))).toEqual([])
    expect([reserved, own]).toEqual([true, false])
  }, 120_000)
})
