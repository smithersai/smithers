/** Private slow-test launcher. It selects existing fixtures, not a new test engine. */
import { spawn, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { accessSync, constants, createReadStream, statSync } from "node:fs"
import { access, stat } from "node:fs/promises"
import { delimiter, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export const nativeTests = [
  "coding-native.test.ts", "coding-workspace-helper.test.ts", "coding-filesystem-native.test.ts",
  "coding-agent-terminal.test.ts", "coding-hosted-tools.test.ts",
  "coding-checks.test.ts", "coding-wiki-check.test.ts", "coding-feedback.test.ts",
  "wiki-citation-uncertainty.test.ts", "moved-off-agent-dispatch.test.ts"
]
// The hosted fixture composes NodeControlHost and loads Node's synchronous module hooks.
const nodeOnly = ["wiki-citation-uncertainty.test.ts", "coding-hosted-tools.test.ts"]
export const bunNativeTests = nativeTests.filter(name => !nodeOnly.includes(name))

// Explicit relative paths make Bun run a file under .smithers instead of treating it as a discovery filter.
export const sourceArgs = (test, bun) => {
  const file = `./.smithers/flows/test/${test}`
  return bun ? ["test", file] : ["--import", "vibelang/register", "--experimental-strip-types", "--test", "--test-concurrency=1", file]
}

// The build entry imports source modules before esbuild takes over. Node
// needs the same VibeLang hook as the source fixtures. Bun uses bunfig.toml.
export const bundleArgs = (mode, bun) => [
  ...(bun ? [] : ["--import", "vibelang/register"]),
  ".smithers/flows/test/coding-host-bundle.mjs",
  mode
]

const digest = async path => {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}
const onPath = name => (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  .map(directory => join(directory, name)).find(candidate => {
    try { accessSync(candidate, constants.X_OK); return statSync(candidate).isFile() }
    catch { return false }
  })
const run = (args, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, args, { stdio: "inherit", env,
    cwd: fileURLToPath(new URL("../../../", import.meta.url)), timeout: 25 * 60_000, killSignal: "SIGTERM" })
  child.once("error", reject)
  child.once("exit", (code, signal) => signal ? reject(new Error(`Coding acceptance ended on ${signal}`))
    : code === 0 ? resolve() : reject(new Error(`Coding acceptance exited ${code ?? 1}`)))
})

export const main = async (mode = "source", selected) => {
  if (mode !== "source" && mode !== "bundle") throw new Error("Coding native gate mode must be source or bundle")
  const available = process.versions.bun ? bunNativeTests : nativeTests
  if (selected !== undefined && (mode !== "source" || !available.includes(selected))) {
    throw new Error("Select an existing source fixture for this runtime, or omit the selection for the full gate")
  }
  // The same selection the build keys through `tools`: the variable, else PATH.
  const helper = process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY || onPath("smithers-jj-export")
  const missing = "Native coding prerequisite is missing: set SMITHERS_WORKSPACE_JJ_EXPORT_BINARY to the built helper"
  if (!helper) throw new Error(missing)
  try {
    await access(helper, constants.R_OK | constants.X_OK)
    if (!(await stat(helper)).isFile()) throw new Error("Expected a regular helper")
  }
  catch { throw new Error(missing) }
  const jj = execFileSync("jj", ["--version"], { encoding: "utf8", timeout: 30_000, maxBuffer: 65_536 }).trim()
  // These are measured preflight facts, not claims that host tools are build outputs.
  console.log(JSON.stringify({ runtime: process.versions.bun ? "bun" : "node",
    runtimeVersion: process.versions.bun ?? process.versions.node, jj,
    helperSha256: await digest(helper) }))
  const env = { ...process.env, SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: resolve(helper) }
  if (mode === "bundle") {
    for (const mode of ["plan", "request"]) await run(bundleArgs(mode, Boolean(process.versions.bun)), env)
  } else {
    for (const test of selected === undefined ? available : [selected]) {
      console.log(`Native coding gate: ${test}`)
      await run(sourceArgs(test, Boolean(process.versions.bun)), env)
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await main(process.argv[2], process.argv[3]) }
  catch (error) { console.error(error instanceof Error ? error.message : "Native coding gate failed"); process.exitCode = 1 }
}
