import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { parse } from "yaml"
import { bunFiles } from "../../src/live/BunSetup.ts"
import { setup } from "../../src/live/Setup.vibe"
import { smthrs } from "../native/own.ts"
import { git, repository, temporary } from "../native/repo.ts"
import { linkTargets } from "../replay/fixture.ts"

const roots: string[] = []
const env = { PATH: process.env.PATH }
const pkg = {
  private: true,
  workspaces: ["packages/*"],
  scripts: { postinstall: "touch ran-install", "test:web": "bun run tests/web.ts" }
}
const project = (files: Record<string, string> = {}) => {
  const root = repository({
    "package.json": JSON.stringify(pkg, null, 2) + "\n",
    "bun.lock": "{}",
    "packages/a/package.json": JSON.stringify({ name: "a" }),
    ...files
  })
  roots.push(root)
  return root
}
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe("setup --bun", () => {
  it("previews without evaluating the checkout and generates once, including a read-only GitHub job", async () => {
    const root = project()
    const read = (path: string) => readFileSync(join(root, path), "utf8")
    expect(await setup(["--bun", "--check"], root, env)).toBe(1)
    expect(git(root, "status", "--porcelain")).toBe("")
    expect(await setup(["--bun"], root, env)).toBe(0)
    const scripts = JSON.parse(read("package.json")).scripts
    expect(scripts.postinstall).toBe(pkg.scripts.postinstall)
    expect(scripts.all).toBe(".smithers/node_modules/.bin/smithers-build")
    for (const task of ["build", "lint", "test", "dev"]) {
      expect(scripts[task]).toBe("bun run all build //.smithers:" + task)
    }
    expect(Object.hasOwn(scripts, "smithers")).toBe(false)
    expect(read(".smithers/WORKSPACE.ts")).toContain("S.Runtime.Bun")
    expect(read(".smithers/PACKAGE.ts")).toContain("S.Shell.Build")
    expect(read(".smithers/README.md")).toContain("bun run build")
    expect(read(".smithers/README.md")).toContain("bun run test:web")
    expect(read(".smithers/README.md")).not.toContain("bun run test:affected")
    const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
    expect(JSON.parse(read(".smithers/package.json")).dependencies).toEqual({
      "@smthrs/build-cli": version,
      "@smthrs/targets": version
    })
    const job = parse(read(".github/workflows/smithers-ci.yml"))
    expect(job.permissions).toEqual({ contents: "read" })
    expect(job.jobs.workspace.steps).toContainEqual({ uses: "./.github/actions/setup-smithers" })
    expect(job.jobs.workspace.steps).toContainEqual({ run: "bun run build" })
    expect(read(".github/actions/setup-smithers/action.yml")).toContain("--frozen-lockfile --ignore-scripts")
    expect(existsSync(join(root, "ran-install"))).toBe(false)
    writeFileSync(join(root, ".smithers/bun.lock"), "{}")
    git(root, "add", "--all")
    expect(await setup(["--bun"], root, env)).toBe(0)
    expect(await setup(["--check", "--bun"], root, env)).toBe(0)
    expect(git(root, "diff")).toBe("")
  })

  it("preserves owner workflows and unrelated scripts, including CRLF", async () => {
    const root = project({
      ".github/workflows/required.yaml": "name: CI\n",
      "package.json": JSON.stringify(pkg, null, 2).replaceAll("\n", "\r\n")
    })
    expect(await setup(["--bun"], root, env)).toBe(0)
    expect(readFileSync(join(root, "package.json"), "utf8")).not.toMatch(/(?<!\r)\n/)
    expect(git(root, "diff", "--", ".github/workflows")).toBe("")
    expect(existsSync(join(root, ".github/workflows/smithers-ci.yml"))).toBe(false)
  })

  it("leaves a concurrent edit to package.json intact", async () => {
    const root = project()
    const manifest = join(root, "package.json")
    const progress = vi.spyOn(console, "log").mockImplementation((line) => {
      if (line === "Added .smithers/WORKSPACE.ts") writeFileSync(manifest, "concurrent edit")
    })
    try {
      expect(await setup(["--bun"], root, env)).toBe(4)
      expect(readFileSync(manifest, "utf8")).toBe("concurrent edit")
    } finally {
      progress.mockRestore()
    }
  })

  it("refuses collisions, symlinks and ambiguous modes before edits", async () => {
    const root = project({ ".github/workflows/smithers-ci.yml": "name: required\n" })
    expect(await setup(["--bun", "--hosted"], root, env)).toBe(2)
    expect(await setup(["--bun"], root, env)).toBe(4)
    expect(git(root, "status", "--porcelain")).toBe("")
    const linked = project()
    symlinkSync(".git", join(linked, ".smithers"), "dir")
    expect(await setup(["--bun"], linked, env)).toBe(4)
    expect(git(linked, "diff")).toBe("")
    expect(existsSync(join(linked, ".git/WORKSPACE.ts"))).toBe(false)
  })

  it("rejects missing locks, unsafe workspace patterns and existing commands", () => {
    const tracked = ["package.json", "bun.lock"]
    for (
      const input of [{}, { ...pkg, workspaces: ["../other"] }, { ...pkg, workspaces: [1] }, { ...pkg, scripts: [] }, {
        ...pkg,
        scripts: { build: "custom" }
      }]
    ) {
      expect(() => bunFiles(tracked, JSON.stringify(input), undefined, "local")).toThrow()
    }
    expect(() => bunFiles([], undefined, undefined, "local")).toThrow()
    expect(() => bunFiles(tracked, JSON.stringify(pkg), "WORKSPACE.ts", "local")).toThrow()
    expect(bunFiles(tracked, JSON.stringify({ workspaces: ["packages/a"] }), undefined, "local").at(-1)?.content)
      .toContain("bun run all")
  })
})

// The generated workspace reads the packages with the repository's own Bun.
describe.skipIf(spawnSync("bun", ["--version"]).status !== 0)("the tasks setup --bun writes", () => {
  it(
    "answer a lint the project calls reusable until an input changes, never a failing one, and rerun any other",
    async () => {
      const log = join(temporary("lint"), "runs")
      const lint = `import { appendFileSync, readFileSync } from "node:fs"
appendFileSync(${JSON.stringify(log)}, "x")
if (readFileSync("src/a.js", "utf8").includes("bad")) process.exit(1)
`
      const root = project({
        ".gitignore": ".flows\nnode_modules\n",
        ".lintrc": "{}\n",
        ".smithers/build.json": JSON.stringify({ inputs: [".lintrc"], reusable: ["lint"] }),
        "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
        "packages/a/package.json": JSON.stringify({ name: "a", scripts: { lint: "node lint.mjs" } }),
        "packages/a/lint.mjs": lint,
        "packages/a/src/a.js": "good\n"
      })
      expect(await setup(["--bun"], root, env)).toBe(0)
      writeFileSync(join(root, ".smithers/bun.lock"), "{}")
      linkTargets(root)
      const run = () => {
        const before = existsSync(log) ? readFileSync(log, "utf8").length : 0
        const { status, stderr, stdout } = spawnSync(smthrs, ["build", "//.smithers:lint", "--ui", "plain"], {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, HOME: root }
        })
        return {
          status,
          ran: (existsSync(log) ? readFileSync(log, "utf8").length : 0) - before,
          output: stderr + stdout
        }
      }
      const first = run()
      expect(first, first.output).toMatchObject({ status: 0, ran: 1 })
      // Every key holds the bytes of this checkout's own sources, and the test files that start with this one compile
      // some of them: until they are done, a run finds a changed key.
      let second = run()
      for (let more = 0; more < 5 && second.ran > 0; more++) second = run()
      expect(second, second.output).toMatchObject({ status: 0, ran: 0 })
      writeFileSync(join(root, "packages/a/src/a.js"), "good, edited\n")
      expect(run()).toMatchObject({ status: 0, ran: 1 })
      writeFileSync(join(root, ".lintrc"), "{ }\n")
      expect(run()).toMatchObject({ status: 0, ran: 1 })
      writeFileSync(join(root, "packages/a/src/a.js"), "bad\n")
      expect(run()).toMatchObject({ status: 1, ran: 1 })
      expect(run()).toMatchObject({ status: 1, ran: 1 })
      // Said of no task, nothing is answered.
      writeFileSync(join(root, "packages/a/src/a.js"), "good\n")
      writeFileSync(join(root, ".smithers/build.json"), JSON.stringify({ inputs: [".lintrc"] }))
      expect(run()).toMatchObject({ status: 0, ran: 1 })
      expect(run()).toMatchObject({ status: 0, ran: 1 })
      // A build has files to put back, and names them.
      writeFileSync(join(root, ".smithers/build.json"), JSON.stringify({ reusable: ["build"] }))
      const refused = run()
      expect(refused.status).not.toBe(0)
      expect(refused.ran).toBe(0)
      expect(refused.output).toContain("Only lint and test can be reusable")
    },
    300_000
  )
})

describe.skipIf(spawnSync("bun", ["--version"]).status !== 0)("the builds setup --bun writes", () => {
  it("restore an unchanged build, and run it again when a file of its package or of one it uses changed", async () => {
    const script = (name: string) =>
      `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
appendFileSync(process.env.HOME + "/runs", "${name}")
mkdirSync("dist", { recursive: true })
writeFileSync("dist/out.js", "${name}")
`
    const root = project({
      ".gitignore": ".flows\nnode_modules\ndist\nruns\n",
      ".smithers/build.json": JSON.stringify({ outputs: { "packages/a": ["dist"], "packages/b": ["dist"] } }),
      "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
      "packages/a/package.json": JSON.stringify({ name: "a", scripts: { build: "node build.mjs" } }),
      "packages/a/build.mjs": script("a"),
      "packages/a/src/a.js": "one\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        dependencies: { a: "workspace:*" },
        scripts: { build: "node build.mjs" }
      }),
      "packages/b/build.mjs": script("b")
    })
    expect(await setup(["--bun"], root, env)).toBe(0)
    writeFileSync(join(root, ".smithers/bun.lock"), "{}")
    linkTargets(root)
    const run = (label: string) => {
      rmSync(join(root, "runs"), { force: true })
      const { status, stderr } = spawnSync(smthrs, ["build", `//.smithers:${label}`, "--ui", "plain"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, HOME: root }
      })
      expect(status, stderr).toBe(0)
      return existsSync(join(root, "runs")) ? readFileSync(join(root, "runs"), "utf8") : ""
    }
    expect(run("build_packages_a")).toBe("a")
    rmSync(join(root, "packages/a/dist"), { recursive: true })
    expect(run("build_packages_a")).toBe("")
    expect(readFileSync(join(root, "packages/a/dist/out.js"), "utf8")).toBe("a")
    writeFileSync(join(root, "packages/a/src/a.js"), "two\n")
    expect(run("build_packages_a")).toBe("a")
    // What nothing confines runs while a build waits for it; the one nothing waits for is answered.
    expect(run("build")).toBe("ab")
    expect(run("build")).toBe("a")
    writeFileSync(join(root, "packages/a/src/a.js"), "three\n")
    expect(run("build")).toBe("ab")
  }, 300_000)
})

describe("explicit Bun workflow wiring", () => {
  const path = ".github/workflows/check.yml"
  const job = `on: [pull_request]
permissions:
  contents: read
jobs:
  other:
    uses: org/repo/.github/workflows/unit.yml@main
  test:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        if: steps.gate.outputs.run == 'true'
        with:
          bun-version: 1.3.14
      - run: bun run test
`
  const args = ["--bun", "--workflow=check.yml"]
  it("edits only the requested step and preserves its gate on rerun", async () => {
    const root = project({ [path]: job })
    expect(await setup([...args, "--check"], root, env)).toBe(1)
    expect(git(root, "status", "--porcelain")).toBe("")
    expect(await setup(args, root, env)).toBe(0)
    expect(readFileSync(join(root, path), "utf8")).toBe(
      job.replace("oven-sh/setup-bun@v2", "./.github/actions/setup-smithers").replace(
        "        with:\n          bun-version: 1.3.14\n",
        ""
      )
    )
    expect(await setup([...args, "--check"], root, env)).toBe(0)
  })
  it("refuses dangerous contexts, unsupported inputs and missing paths before writing", async () => {
    for (
      const text of [
        job.replace("read", "write"),
        job.replace("pull_request", "pull_request_target"),
        job.replace("1.3.14", "latest"),
        job.replace("actions/checkout", "other/checkout"),
        job.replace("checkout@v4", "checkout@v4\n        with:\n          path: source"),
        job.replace("checkout@v4", "checkout@v4\n        with:\n          path: $PATH"),
        job.replace("1.3.14", "1.3.14\n          no-cache: true"),
        job.replace("oven-sh/setup-bun", "other/action"),
        job.replace("@v2", "@v2 # keep")
      ]
    ) {
      const root = project({ [path]: text })
      expect(await setup(args, root, env)).toBe(4)
      expect(git(root, "status", "--porcelain")).toBe("")
    }
    const root = project()
    expect(await setup(args, root, env)).toBe(4)
    expect(await setup(["--bun", "--workflow=../bad.yml"], root, env)).toBe(2)
    expect(await setup(["--workflow=check.yml"], root, env)).toBe(2)
    expect(git(root, "status", "--porcelain")).toBe("")
  })
})
