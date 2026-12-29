/**
 * The 60-second demo, executed: edit a flow and keep the work.
 *
 * Nothing here stands in for anything. Each act is a real `node` process
 * running a real program against one SQLite file, and the flow's `RunTests`
 * step starts a real `node --test`. The test file appends a line to a counter
 * file each time it is loaded, so "the tests did not run" is read from disk,
 * not from the program's own account of itself.
 *
 * The tests after it follow `docs/guides/change-a-flow-and-keep-the-work.md`
 * from top to bottom: they start from its printed program, apply each printed
 * edit, and compare every run with the output the guide prints for it.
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

// The guide's program reads ISSUE, so one exported by the developer's shell must not reach it.
const { ISSUE: _issue, ...inherited } = process.env

const node = (file: string, args: ReadonlyArray<string>, cwd: string, env: Record<string, string>) => {
  const child = spawnSync(process.execPath, ["--import", register, file, ...args], {
    cwd,
    env: { ...inherited, ...env },
    encoding: "utf8",
    timeout: 180_000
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

  /** The fenced blocks of one language between a heading and the next heading of its level or above. */
  const under = (heading: string, language: string) => {
    const start = guide.indexOf(`\n${heading}\n`)
    if (start < 0) throw new Error(`Guide has no section ${heading}`)
    const body = guide.slice(start + heading.length + 2)
    const level = heading.indexOf(" ")
    const end = body.search(new RegExp(`^#{2,${level}} `, "m"))
    const section = end < 0 ? body : body.slice(0, end)
    return [...section.matchAll(new RegExp("^```" + language + "\\n([\\s\\S]*?)^```$", "gm"))].map((match) => match[1]!)
  }
  /** Replaces the one part of `fix.ts` a printed block stands for. */
  const edit = (part: RegExp, block: string) => {
    const path = join(project, "fix.ts")
    const before = readFileSync(path, "utf8")
    const after = before.replace(part, () => block.trimEnd())
    expect(after).not.toBe(before)
    writeFileSync(path, after)
  }
  const flowDeclaration = /const Fix = Flow\.make\("fix\/Fix", \{[\s\S]*?\n\}\)/
  const testsDeclaration = /const RunTests = Action\.make\("fix\/RunTests", \{[\s\S]*?\n\}\)/
  const testsCode = /RunTests\.toLayer\([\s\S]*?\{ implementationVersion: "v\d" \}\n *\)/
  const execution = /const result = await Effect\.runPromise\([\s\S]*?\n\)/
  const withInput = (issue: string) => node(join(project, "fix.ts"), [], project, { ISSUE: issue })
  const expectOutput = (run: ReturnType<typeof fix>, block: string) => {
    expect(run.lines).toEqual(output(block))
    expect(run.stderr).toBe("")
    expect(run.status).toBe(0)
  }

  it("plans three steps and runs only the appended one", () => {
    const heading = "## Add a step"
    const [plan, appended] = under(heading, "text")
    edit(flowDeclaration, under(heading, "ts")[0]!)
    expectOutput(fix("--plan"), plan!)
    expectOutput(fix(), appended!)
  }, 600_000)

  it("reruns the edited middle step and the step that reads its result", () => {
    const heading = "## Edit a step in the middle"
    edit(flowDeclaration, under(heading, "ts")[0]!)
    expectOutput(fix(), under(heading, "text")[0]!)
  }, 300_000)

  it("fails red when math.test.mjs breaks, and serves the green result again once it is restored", () => {
    const heading = "## Break the test file and watch reuse refuse"
    const broken = under(heading, "bash")[0]!.match(/^cat <<'EOF' > workspace\/math\.test\.mjs\n([\s\S]*?\n)EOF\n/)
    const printed = output(under(heading, "text")[0]!)
    expect(printed.pop()).toBe("...")
    const path = join(project, "workspace/math.test.mjs")
    const working = readFileSync(path, "utf8")

    writeFileSync(path, broken![1]!)
    const red = fix()
    expect(red.status).toBe(1)
    expect(red.lines).toEqual([printed[0]])
    // The guide prints stderr straight after the step line, so the lines must be whole, in order and adjacent.
    // Split on either host line ending without trimming or dropping any output.
    const errors = red.stderr.split(/\r?\n/)
    const start = errors.indexOf(printed[1]!)
    expect(errors.slice(start, start + printed.length - 1)).toEqual(printed.slice(1))

    writeFileSync(path, working)
    const restored = fix()
    expect(restored.lines).toContain("0 of 3 steps ran")
    expect(restored.stderr).toBe("")
    expect(restored.status).toBe(0)
  }, 600_000)

  it("keeps the old result when a step's code changes, until both implementation versions do", () => {
    const heading = "## Edit a step's code"
    const [codeOnly, declaration, code] = under(heading, "ts")
    const [unchanged, bumped, mismatch] = under(heading, "text")

    edit(testsCode, codeOnly!)
    expectOutput(fix(), unchanged!)

    // Only the declaration is bumped, so the two values differ and nothing runs.
    edit(testsDeclaration, declaration!)
    const refused = fix()
    expect(`${refused.stdout}${refused.stderr}`).toContain(mismatch!.trimEnd())
    expect(refused.stdout).not.toContain("ran       ")
    expect(refused.status).not.toBe(0)

    edit(testsCode, code!)
    expectOutput(fix(), bumped!)
  }, 600_000)

  it("runs every step when the flow's input changes", () => {
    const heading = "## Change the input"
    expect(under(heading, "bash")[0]!.trimEnd()).toBe("ISSUE=\"#43\" node fix.ts")
    expectOutput(withInput("#43"), under(heading, "text")[0]!)
  }, 300_000)

  it("returns a finished run's result for its executionId, ignoring edits and refusing another input", () => {
    const heading = "### Same executionId, same result"
    const [named, edited, conflict] = under(heading, "text")
    const unnamed = readFileSync(join(project, "fix.ts"), "utf8").match(execution)![0]

    edit(execution, under(heading, "ts")[0]!)
    expectOutput(fix(), named!)
    edit(/reporter: "tap"/, "reporter: \"dot\"")
    expectOutput(fix(), named!)

    const refused = withInput("#43")
    expect(`${refused.stdout}${refused.stderr}`).toContain(conflict!.trimEnd())
    expect(refused.stdout).not.toContain("ran       ")
    expect(refused.status).not.toBe(0)

    edit(execution, unnamed)
    expectOutput(fix(), edited!)
  }, 900_000)
})
