/**
 * The 60-second demo, executed: edit a flow and keep the work.
 *
 * Nothing here stands in for anything. Each act is a real `node` process
 * running a real program against one SQLite file, and the flow's `RunTests`
 * step starts a real `node --test`. The test file appends a line to a counter
 * file each time it is loaded, so "the tests did not run" is read from disk,
 * not from the program's own account of itself.
 *
 * The last two tests run the first TypeScript block of
 * `docs/guides/change-a-flow-and-keep-the-work.md` exactly as printed.
 */
import { afterAll, describe, expect, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const packageRoot = fileURLToPath(new URL("../", import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), "flows-guide-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

// This checkout exports TypeScript and VibeLang source, so a child process
// loads it through VibeLang's register hook. A published install needs none.
const register = import.meta.resolve("vibelang/register")

const node = (file: string, args: ReadonlyArray<string>, cwd: string, env: Record<string, string>) => {
  const child = spawnSync(process.execPath, ["--import", register, file, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 240_000
  })
  return { status: child.status, stdout: child.stdout, stderr: child.stderr, lines: child.stdout.trimEnd().split("\n") }
}

describe("change a flow and keep the work, with a real test run", () => {
  const workspace = join(scratch, "workspace")
  const counter = join(scratch, "test-invocations")
  const program = fileURLToPath(new URL("./fixtures/guide-aha/fix.ts", import.meta.url))

  const working = "export const sum = (a, b) => a + b\n"
  const broken = "export const sum = (a, b) => a - b\n"
  mkdirSync(workspace)
  writeFileSync(join(workspace, "sum.mjs"), working)
  writeFileSync(
    join(workspace, "sum.test.mjs"),
    [
      "import assert from \"node:assert/strict\"",
      "import { appendFileSync } from \"node:fs\"",
      "import test from \"node:test\"",
      "import { sum } from \"./sum.mjs\"",
      "",
      "appendFileSync(process.env.AHA_COUNTER, \"loaded\\n\")",
      "test(\"sum adds\", () => assert.equal(sum(2, 3), 5))",
      ""
    ].join("\n")
  )

  /** How many times `node --test` has loaded the test file, read from disk. */
  const testRuns = () => existsSync(counter) ? readFileSync(counter, "utf8").split("\n").filter(Boolean).length : 0
  const act = (steps: 2 | 3, ...args: ReadonlyArray<string>) =>
    node(program, args, scratch, { AHA_WORKSPACE: workspace, AHA_COUNTER: counter, AHA_STEPS: String(steps) })

  const passed = "node --test sum.test.mjs passed: plan for #42"
  const failed = "node --test sum.test.mjs failed with exit code 1: plan for #42"

  it("runs only what each edit changed, and reruns the tests when a file they read changes", () => {
    // Act 1: the plan, before anything runs.
    const plan = act(2, "--plan")
    expect(plan.lines).toEqual([
      "will run  fix/MakePlan",
      "will run  fix/RunTests",
      "2 steps planned. Nothing has run."
    ])
    expect(plan.status).toBe(0)
    expect(testRuns()).toBe(0)
    expect(existsSync(join(workspace, ".flows"))).toBe(false)

    // Act 2: the first run does everything, and the tests really pass.
    const first = act(2)
    expect(first.lines).toEqual([
      "ran       fix/MakePlan",
      "ran       fix/RunTests",
      `result    ${passed}`,
      "2 of 2 steps ran"
    ])
    // The terminal shows the program's lines and nothing else.
    expect(first.stderr).toBe("")
    expect(first.status).toBe(0)
    expect(testRuns()).toBe(1)

    // Act 3: an unchanged run does nothing.
    const again = act(2)
    expect(again.lines).toEqual([`result    ${passed}`, "0 of 2 steps ran"])
    expect(again.status).toBe(0)
    expect(testRuns()).toBe(1)

    // Act 4: a third step is appended. Only it runs; the tests are not started.
    expect(act(3, "--plan").lines).toEqual([
      "will run  fix/MakePlan",
      "will run  fix/RunTests",
      "will run  fix/WriteReport",
      "3 steps planned. Nothing has run."
    ])
    const appended = act(3)
    expect(appended.lines).toEqual([
      "ran       fix/WriteReport",
      `result    report: ${passed}`,
      "1 of 3 steps ran"
    ])
    expect(appended.status).toBe(0)
    expect(testRuns()).toBe(1)

    // Act 5: a file the tests read changes on disk. The recorded pass is not
    // served: the tests start again and fail, and the plan is still reused.
    writeFileSync(join(workspace, "sum.mjs"), broken)
    const red = act(3)
    expect(red.lines).toEqual([
      "ran       fix/RunTests",
      "ran       fix/WriteReport",
      `result    report: ${failed}`,
      "2 of 3 steps ran"
    ])
    expect(red.status).toBe(1)
    expect(testRuns()).toBe(2)

    // Act 6: the file goes back. Its contents match the first run's, so the
    // recorded pass is served again and the tests are not started.
    writeFileSync(join(workspace, "sum.mjs"), working)
    const green = act(3)
    expect(green.lines).toEqual([`result    report: ${passed}`, "0 of 3 steps ran"])
    expect(green.status).toBe(0)
    expect(testRuns()).toBe(2)
  }, 900_000)
})

describe("the guide's program as printed", () => {
  const guide = readFileSync(join(packageRoot, "docs/guides/change-a-flow-and-keep-the-work.md"), "utf8")
  /** Every fenced block of one language, in the order the guide prints them. */
  const blocks = (language: string) =>
    [...guide.matchAll(new RegExp("^```" + language + "\\n([\\s\\S]*?)^```$", "gm"))].map((match) => match[1]!)
  const output = (block: string) => block.trimEnd().split("\n")

  // The project the guide's `npm install` produces, with this checkout's
  // packages in place of the published ones.
  const project = join(scratch, "fix")
  const require = createRequire(join(packageRoot, "package.json"))
  const installed = (name: string) => dirname(require.resolve(`${name}/package.json`))
  mkdirSync(join(project, "node_modules/@smthrs"), { recursive: true })
  mkdirSync(join(project, "workspace"), { recursive: true })
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "fix", type: "module" }))
  symlinkSync(packageRoot.replace(/\/$/, ""), join(project, "node_modules/@smthrs/flows"))
  symlinkSync(installed("@smthrs/platform-node"), join(project, "node_modules/@smthrs/platform-node"))
  symlinkSync(installed("effect"), join(project, "node_modules/effect"))
  const mathTest = blocks("bash")[0]!.match(/cat <<'EOF' > workspace\/math\.test\.mjs\n([\s\S]*?)\nEOF/)
  if (!mathTest) throw new Error("Guide prerequisites block is missing workspace/math.test.mjs")
  writeFileSync(join(project, "workspace/math.test.mjs"), `${mathTest[1]!}\n`)
  writeFileSync(join(project, "fix.ts"), blocks("ts")[0]!)
  const fix = (...args: ReadonlyArray<string>) => node(join(project, "fix.ts"), args, project, {})

  it("prints the documented plan and writes nothing", () => {
    const plan = fix("--plan")
    expect(plan.lines).toEqual(output(blocks("text")[0]!))
    expect(plan.status).toBe(0)
    expect(existsSync(join(project, "workspace/.flows"))).toBe(false)
  }, 300_000)

  it("prints the documented output for the first run and for the unchanged run", () => {
    const first = fix()
    expect(first.lines).toEqual(output(blocks("text")[1]!))
    expect(first.stderr).toBe("")
    expect(first.status).toBe(0)
    const again = fix()
    expect(again.lines).toEqual(output(blocks("text")[2]!))
    expect(again.stderr).toBe("")
    expect(again.status).toBe(0)
  }, 600_000)

  it("reuses prior steps after appending WriteReport, then fails red when math.test.mjs breaks", () => {
    const initialFix = blocks("ts")[0]!
    const appendedBlock = blocks("ts")[1]!
    const updatedFix = initialFix.replace(
      /const Fix = Flow\.make\("fix\/Fix", \{[\s\S]*?\n\}\)/,
      appendedBlock.trimEnd()
    )
    expect(updatedFix).not.toBe(initialFix)
    writeFileSync(join(project, "fix.ts"), updatedFix)

    const appended = fix()
    expect(appended.lines).toEqual(output(blocks("text")[4]!))
    expect(appended.stderr).toBe("")
    expect(appended.status).toBe(0)

    // Break the real test file on disk: MakePlan stays reused, RunTests fails red, WriteReport does not run.
    const mathPath = join(project, "workspace/math.test.mjs")
    const originalMath = readFileSync(mathPath, "utf8")
    writeFileSync(mathPath, originalMath.replace("assert.equal(1 + 1, 2)", "assert.equal(1 + 1, 3)"))
    const red = fix()
    expect(red.status).toBe(1)
    expect(red.lines).toContain("ran       fix/RunTests")
    expect(red.lines).not.toContain("ran       fix/MakePlan")
    expect(red.lines).not.toContain("ran       fix/WriteReport")
    expect(`${red.stdout}${red.stderr}`).toContain("math.test.mjs failed (exit 1)")

    // Restoring math.test.mjs serves the recorded green result again (0 of 3 steps ran).
    writeFileSync(mathPath, originalMath)
    const restored = fix()
    expect(restored.status).toBe(0)
    expect(restored.lines).toContain("0 of 3 steps ran")
  }, 600_000)
})
