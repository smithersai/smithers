import { describe, expect, it } from "vitest"
import {
  incrementalTypecheckArgs,
  selectCheckFiles,
  selectWorkspaceChecks,
  turboTypecheckFilters,
  workspaceInstallKey
} from "../../src/predictive/WorkspaceChecks.ts"

const manifest = (name: string, extra = {}) =>
  JSON.stringify({ name, scripts: { typecheck: "tsc --noEmit" }, ...extra })

const snapshot = () =>
  new Map([
    ["package.json", JSON.stringify({ workspaces: { packages: ["packages/*", "packages/sdk/js"] } })],
    ["packages/sdk/js/package.json", manifest("@lib/sdk", { peerDependencies: { app: "*" } })],
    ["packages/sdk/package.json", manifest("other")],
    ["packages/bridge/package.json", JSON.stringify({ name: "bridge", dependencies: { "@lib/sdk": "workspace:*" } })],
    ["packages/app/package.json", manifest("app", { devDependencies: { bridge: "*" } })],
    ["packages/desktop/package.json", manifest("desktop", { optionalDependencies: { app: "workspace:^" } })],
    ["packages/desktop/src/main.ts", "export {}"],
    ["packages/fixture/package.json", "{\"name\":\"fixture\"}"]
  ])

const plan = (changed: Array<string>, files = snapshot(), script = "typecheck") =>
  selectWorkspaceChecks({ files, changed, script })

describe("shared configuration overrides exclusions", () => {
  it.each([
    "npm-shrinkwrap.json",
    "pnpm-workspace.yaml",
    ".pnpmfile.cjs",
    ".npmrc",
    ".yarnrc.yml",
    "bunfig.toml",
    "tsconfig.base.json",
    "packages/desktop/tsconfig.json",
    "packages/app/jsconfig.json",
    "packages/app/PACKAGE.JSON"
  ])("keeps the full checks for %s", (path) => {
    const source = "packages/desktop/src/main.ts"
    const files = snapshot().set(path, "{}")
    const options = { files, exclude: [path] }
    for (const changed of [[path], [source, path]]) {
      expect(selectWorkspaceChecks({ ...options, changed, script: "typecheck" })).toEqual({ scope: "all" })
      expect(selectCheckFiles({ ...options, changed, include: ["**/*.ts"], invalidate: [] }))
        .toEqual({ scope: "all" })
    }
  })
})

describe("workspace checks", () => {
  it("selects the closest owner and consumers, crossing cycles and packages without scripts", () => {
    expect(plan(["packages/sdk/js/removed.ts", "packages/app/src/view.ts"])).toEqual({
      scope: "packages",
      packages: ["@lib/sdk", "app", "desktop"]
    })
    expect(plan(["packages/desktop/src/main.ts"])).toEqual({ scope: "packages", packages: ["desktop"] })
    expect(plan(["packages/fixture/read.ts"])).toEqual({ scope: "skip" })
  })
  it("reads a fresh graph after workspace edits and includes both sides of moves", () => {
    const files = snapshot()
    files.set("package.json", "{\"workspaces\":[\"packages/*\"]}")
    files.set("packages/desktop/package.json", manifest("desktop"))
    expect(plan(["packages/app/main.ts", "packages/sdk/src/moved.ts"], files)).toEqual({
      scope: "packages",
      packages: ["app", "other"]
    })
    expect(plan(["packages/app/x", "packages/desktop/x", "packages/sdk/x"], files)).toEqual({ scope: "all" })
    expect(plan(["packages/applet/file.ts"])).toEqual({ scope: "all" })
  })
  it("widens for unknown or ambiguous ownership", () => {
    for (
      const value of [
        "broken",
        "null",
        "{}",
        manifest("app"),
        manifest("--all"),
        manifest("desktop", { dependencies: 1 }),
        manifest("desktop", { scripts: false }),
        manifest("desktop", { scripts: { typecheck: 2 } }),
        manifest("desktop", { dependencies: { x: 4 } }),
        manifest("desktop", { dependencies: { x: "link:../app" } })
      ]
    ) {
      expect(plan(["packages/app/x"], snapshot().set("packages/desktop/package.json", value))).toEqual({ scope: "all" })
    }
    for (const root of ["{}", "{\"workspaces\":[\"!apps/*\"]}", "{\"workspaces\":[1]}"]) {
      expect(plan(["packages/app/x"], snapshot().set("package.json", root))).toEqual({ scope: "all" })
    }
    expect(plan(["packages/app/x"], snapshot().set("package.json", "{\"workspaces\":[\"packages/*\",\"./tools/*\"]}")))
      .toEqual({ scope: "all" })
    expect(plan(["packages/app/x"], new Map())).toEqual({ scope: "all" })
    expect(plan([], snapshot(), "")).toEqual({ scope: "all" })
  })
  it("distinguishes a skip from an unfiltered command and preserves global invalidations", () => {
    const select = (...changed: Array<string>) =>
      selectWorkspaceChecks({ files: snapshot(), changed, script: "typecheck", exclude: ["**/*.md", "**/*.json"] })
    expect(select("README.md")).toEqual({ scope: "skip" })
    expect(select("packages/app/package.json")).toEqual({ scope: "all" })
    for (const global of ["bun.lock", "tsconfig.json", "../file", "packages/desktop/../app/x", "a\\b", "/x"]) {
      expect(plan(["packages/app/main.ts", global])).toEqual({ scope: "all" })
    }
  })
})

describe("independent file checks", () => {
  const files = new Set(["src/b.js", "a.cjs", "eslint.config.js", "unknown.ts"])
  const select = (...changed: Array<string>) =>
    selectCheckFiles({
      files,
      changed,
      include: ["**/*.{js,cjs}"],
      exclude: ["**/*.md"],
      invalidate: ["eslint.config.*", "rules/**"]
    })
  it("deduplicates live inputs and only drops declared exclusions", () => {
    expect(select("src/b.js", "a.cjs", "src/b.js", "CHANGELOG.md")).toEqual({
      scope: "files",
      files: ["a.cjs", "src/b.js"]
    })
    expect(select("docs/guide.md")).toEqual({ scope: "skip" })
    expect(selectCheckFiles({ files, changed: [], include: [], invalidate: [] })).toEqual({ scope: "skip" })
  })
  it("falls back on removals, configuration, unknown inputs and lockfile changes", () => {
    for (const other of ["missing.js", "eslint.config.js", "rules/README.md", "unknown.ts", "package-lock.json"]) {
      expect(select("src/b.js", other)).toEqual({ scope: "all" })
    }
  })
})

describe("prepared workspace identity", () => {
  const files = new Map([
    ["package.json", "root"],
    ["bun.lock", "lock"],
    ["packages/app/package.json", "app"],
    ["packages/app/main.ts", "main"]
  ])
  const options = { files, manager: "bun" as const, environment: "repo/linux/bun@1", extraInputs: ["native/**"] }
  const key = workspaceInstallKey(options)

  it("allows source changes and enumeration order to differ without changing the install", () => {
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    expect(workspaceInstallKey({ ...options, files: new Map([...files].reverse()).set("packages/app/main.ts", "v2") }))
      .toBe(key)
    expect(workspaceInstallKey({ ...options, environment: "repo/darwin/bun@1" })).not.toBe(key)
  })
  it.each([
    "package.json",
    "packages/app/package.json",
    "bun.lock",
    "bunfig.toml",
    "packages/app/.npmrc",
    "patches/lib.patch",
    "packages/app/script/fix.ts",
    "scripts/install.sh",
    ".github/actions/install/action.yml",
    "native/build.c",
    "packages/lib/binding.gyp"
  ])("tracks changes, additions and removals for %s", (path) => {
    const changed = new Map(files).set(path, "changed")
    const next = workspaceInstallKey({ ...options, files: changed })
    expect(next).toBeDefined()
    expect(next).not.toBe(key)
    changed.delete(path)
    expect(workspaceInstallKey({ ...options, files: changed })).not.toBe(next)
  })
  it("separates package managers and accepts native lock formats", () => {
    for (const path of ["npm-shrinkwrap.json", "package-lock.json"]) {
      const both = new Map(files).set(path, "lock")
      const npm = workspaceInstallKey({ ...options, files: both, manager: "npm" })
      expect(npm).toBeDefined()
      expect(npm).not.toBe(workspaceInstallKey({ ...options, files: both }))
    }
    const binary = new Map(files).set("bun.lockb", "binary")
    binary.delete("bun.lock")
    expect(workspaceInstallKey({ ...options, files: binary })).toBeDefined()
  })
  it("requires the matching lock, environment, root manifest and unambiguous input identities", () => {
    expect(workspaceInstallKey({ ...options, manager: "npm" })).toBeUndefined()
    expect(workspaceInstallKey({ ...options, environment: "  " })).toBeUndefined()
    const missing = new Map(files)
    missing.delete("package.json")
    expect(workspaceInstallKey({ ...options, files: missing })).toBeUndefined()
    for (const [path, value] of [["bun.lock", ""], ["bad/../package.json", "a"]] as const) {
      expect(workspaceInstallKey({ ...options, files: new Map(files).set(path, value) })).toBeUndefined()
    }
  })
})

describe("incremental typechecking", () => {
  const filters = (files: Map<string, string>, ...changed: Array<string>) =>
    turboTypecheckFilters({ files, changed, script: "typecheck" })

  it("distinguishes a skipped check from a full Turbo invocation", () => {
    const files = snapshot()
    expect(filters(files)).toBeUndefined()
    expect(filters(files, "packages/fixture/read.ts")).toBeUndefined()
    expect(filters(files, "packages/desktop/src/main.ts")).toEqual(["--filter=desktop"])
    expect(filters(files, "packages/app/src/new.ts", "packages/sdk/src/old.ts")).toEqual([])
    expect(filters(files, "unknown/file.ts")).toEqual([])
    expect(filters(files, "packages/app/tsconfig.test.json")).toEqual([])
    expect(filters(files, "packages/app/types.d.mts")).toEqual([])
  })

  it.each([
    "{ // reference\n \"references\": [{\"path\": \"../sdk\"},], }",
    "{\"references\": [{\"path\": \"../sdk/tsconfig.lib.json\"}]}",
    "{\"compilerOptions\": {\"paths\": {\"other/*\": [\"./src/*\", \"../sdk/src/*\"]}}}",
    "{\"include\": [\"../sdk/**/*.ts\"]}",
    "{\"files\": [\"../sdk/index.ts\"]}"
  ])("follows TypeScript inputs across cycles and re-reads changed configs: %s", (text) => {
    const config = "packages/app/tsconfig.build.json"
    const files = snapshot().set("packages/unrelated/package.json", manifest("unrelated")).set(config, text)
    const changed = "packages/sdk/index.ts"
    expect(filters(files, changed)).toEqual(["--filter=@lib/sdk", "--filter=app", "--filter=desktop", "--filter=other"])
    expect(plan([changed], files)).toEqual({ scope: "packages", packages: ["other"] })
    expect(filters(files.set(config, "{}"), changed)).toEqual(["--filter=other"])
  })

  it.each([
    "{",
    "[]",
    "{\"references\":1}",
    "{\"references\":[{}]}",
    "{\"references\":[{\"path\":\"../../missing\"}]}",
    "{\"references\":[{\"path\":\"/outside\"}]}",
    "{\"references\":[{\"path\":\"../../../app\"}]}",
    "{\"compilerOptions\":{\"baseUrl\":\".\"}}",
    "{\"compilerOptions\":{\"paths\":{\"x\":true}}}",
    "{\"compilerOptions\":{\"paths\":{\"x\":[\"../*/src\"]}}}",
    "{\"files\":false}"
  ])("widens on an ambiguous project graph: %s", (text) => {
    const files = snapshot().set("packages/app/tsconfig.json", text)
    expect(filters(files, "packages/desktop/src/main.ts")).toEqual([])
  })

  it("resolves inherited aliases at their declaring config, even outside the workspaces", () => {
    const files = snapshot()
      .set("packages/unrelated/package.json", manifest("unrelated"))
      .set("packages/app/tsconfig.json", "{\"extends\":[\"@org/preset\",\"../../tsconfig.shared\"]}")
      .set("tsconfig.shared.json", "{\"extends\":\"./configs/tsconfig.json\"}")
      .set("configs/tsconfig.json", "{\"compilerOptions\":{\"paths\":{\"lib\":[\"../packages/sdk/src\"]}}}")
    expect(filters(files, "packages/sdk/src/x.ts")).toEqual([
      "--filter=@lib/sdk",
      "--filter=app",
      "--filter=desktop",
      "--filter=other"
    ])
    files.set("configs/tsconfig.json", "{\"extends\":\"../tsconfig.shared.json\"}")
    expect(filters(files, "packages/sdk/src/x.ts")).toEqual([])
    files.delete("configs/tsconfig.json")
    expect(filters(files, "packages/sdk/src/x.ts")).toEqual([])
  })

  it("keeps root tasks, missing workspace scripts and ambiguous substitutions", () => {
    const files = snapshot()
    const source = "packages/desktop/src/main.ts"
    expect(filters(files.set("turbo.json", "{\"tasks\":{\"//#typecheck\":{}}}"), source)).toEqual([])
    expect(filters(files.set("turbo.json", "{ \"tasks\": { \"typecheck\": {} } }"), source)).toEqual([
      "--filter=desktop"
    ])
    expect(turboTypecheckFilters({ files, changed: [source], script: "root-only" })).toEqual([])
    for (const target of ["${unknown}/../desktop", "foo/*/../desktop"]) {
      files.set("packages/app/tsconfig.json", JSON.stringify({ include: [target] }))
      expect(filters(files, source)).toEqual([])
    }
  })

  it("anchors configDir at the consuming project when inherited", () => {
    const files = snapshot()
      .set("packages/app/tsconfig.json", "{\"extends\":\"../../tsconfig.shared.json\"}")
      .set("tsconfig.shared.json", "{\"include\":[\"${configDir}/../fixture/*.ts\"]}")
    expect(filters(files, "packages/fixture/new.ts")).toEqual(["--filter=@lib/sdk", "--filter=app", "--filter=desktop"])
    expect(filters(files, "packages/desktop/src/main.ts")).toEqual(["--filter=desktop"])
  })

  it("checks shared Turbo globs before exclusions and accepts relative workspace patterns", () => {
    const files = snapshot()
      .set("package.json", "{\"workspaces\":[\"./packages/*\"]}")
      .set("turbo.jsonc", "{\"tasks\":{\"typecheck\":{}}, \"globalDependencies\":[\"packages/desktop/codegen/**\"]}")
    expect(filters(files, "packages/desktop/main.ts")).toEqual(["--filter=desktop"])
    const shared = "packages/desktop/codegen/item.ts"
    expect(
      turboTypecheckFilters({
        files,
        changed: [shared],
        exclude: [shared],
        script: "typecheck"
      })
    ).toEqual([])
  })

  it("tracks the target of an npm alias as well as its local name", () => {
    const files = snapshot().set(
      "packages/sdk/package.json",
      manifest("other", { dependencies: { alias: "npm:desktop@1" } })
    )
    expect(filters(files, "packages/desktop/src/main.ts")).toEqual(["--filter=desktop", "--filter=other"])
  })

  it("isolates compiler state by environment and project and omits reuse without an identity", () => {
    const args = (project = "packages/app/tsconfig.json", environment = "ts-7.1/linux/lock/config") =>
      incrementalTypecheckArgs({ project, environment, stateDirectory: ".state" })
    const plain = ["--project", "packages/app/tsconfig.json", "--noEmit"]
    expect(args(undefined, " ")).toEqual(plain)
    expect(args()).toEqual([
      ...plain,
      "--incremental",
      "--tsBuildInfoFile",
      expect.stringMatching(
        /^\.state\/[a-f0-9]{64}\.tsbuildinfo$/
      )
    ])
    expect(args()[5]).toBe(args()[5])
    expect(args("packages/other/tsconfig.json")[5]).not.toBe(args()[5])
    expect(args(undefined, "new compiler")[5]).not.toBe(args()[5])
  })
})
