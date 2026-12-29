/** Which import sites one module spells, and what each resolves to in a real tree. */
import * as SafeFs from "@smthrs/targets/SafeFs"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as NodePath from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { CachedResult, CacheStore } from "../src/Cache.ts"
import * as Facts from "../src/internal/ModuleEvidence.ts"
import * as Resolver from "../src/Resolver.ts"
import { withFsPromise } from "./helpers/BuiltinFs.ts"

let root: string

const write = async (relative: string, text: string): Promise<void> => {
  const path = NodePath.join(root, relative)
  await Fs.mkdir(NodePath.dirname(path), { recursive: true })
  await Fs.writeFile(path, text)
}

const closureOf = async (entry: string, options: Partial<Parameters<typeof Resolver.computeClosure>[0]> = {}) => {
  const config = await Resolver.loadResolverConfig({ workspaceRoot: root })
  const { result } = await Resolver.computeClosure({ config, entries: [entry], ...options })
  return {
    files: result.files.map((file) => file.path),
    packages: result.packages,
    unresolved: result.unresolved.map((issue) => issue.specifier),
    dynamic: result.dynamic.map((issue) => issue.specifier)
  }
}

beforeEach(async () => {
  root = await Fs.realpath(await Fs.mkdtemp(NodePath.join(Os.tmpdir(), "smthrs-resolver-sites-")))
})

afterEach(async () => {
  await Fs.rm(root, { recursive: true, force: true })
})

describe("import sites", () => {
  const sites = (...lines: ReadonlyArray<string>) => Resolver.extractSpecifiers("entry.ts", lines.join("\n"))

  it("reads require as a resolution mode, and no other attribute", () => {
    expect(sites(
      `import a from "./a.json" with { type: "json" }`,
      `import type { B } from "#b" with { "resolution-mode": "import" }`,
      "import type { C } from \"#c\" with { \"resolution-mode\": `require` }",
      `import type { D } from "#d" with { "resolution-mode": mode }`
    )).toEqual([
      { specifier: "./a.json", dynamic: false },
      { specifier: "#b", dynamic: false },
      { specifier: "#c", dynamic: false, resolutionMode: "require" },
      { specifier: "#d", dynamic: false }
    ])
  })

  it("reads JSDoc import tags in a TypeScript file", () => {
    expect(sites(
      `/** @import { A } from "./a.ts" */`,
      "export const a = 1",
      `/** @import { B } from "#b" with { "resolution-mode": "require" } */`,
      "export const b = 1",
      "/** @import { C } from ./c.ts */",
      "export const c = 1"
    )).toEqual([
      { specifier: "./a.ts", dynamic: false, mode: "import-type" },
      { specifier: "#b", dynamic: false, mode: "import-type", resolutionMode: "require" }
    ])
  })

  it("names no file for an empty reference directive", () => {
    expect(sites(
      `/// <reference path="" />`,
      `/// <reference types="" />`,
      `/// <reference lib="" />`,
      "export {}"
    )).toEqual([])
  })

  it("keeps a call without an argument as a dynamic site", () => {
    expect(sites("import()", "require()", "import.meta.resolve()")).toEqual([
      { specifier: "import()", dynamic: true },
      { specifier: "require()", dynamic: true },
      { specifier: "import.meta.resolve()", dynamic: true, mode: "resolve" }
    ])
  })

  it.each([
    "import.meta.glob()",
    "import.meta.glob([])",
    `import.meta.glob(["./a/*.ts", other])`,
    `import.meta.glob("!./a/*.ts")`,
    `import.meta.glob("./a/*.ts", options)`,
    `import.meta.glob("./a/*.ts", { ...options })`,
    `import.meta.glob("./a/*.ts", { [option]: true })`,
    `import.meta.glob("./a/*.ts", { caseSensitive: false })`
  ])("refuses to list the files of %s", (call) => {
    expect(sites(call)).toEqual([{ specifier: call, dynamic: true, mode: "glob" }])
  })

  it("lists a glob whose options change no path", () => {
    expect(sites(`import.meta.glob("./a/*.ts", { "exhaustive": true, as: "raw", import: "default" })`)).toEqual([
      { specifier: "./a/*.ts", dynamic: false, mode: "glob", globPatterns: ["./a/*.ts"] }
    ])
  })
})

describe("resolution in a real tree", () => {
  const view = (): Resolver.TreeView => ({
    root,
    kind: async (path) => {
      const stat = await Fs.stat(NodePath.join(root, path)).catch(() => undefined)
      return stat === undefined ? null : stat.isDirectory() ? "dir" : "file"
    }
  })
  const resolveAll = async (
    compilerOptions: Record<string, unknown>,
    from: string,
    mode: "triple-slash-path" | "triple-slash-types" | undefined,
    specifiers: ReadonlyArray<string>
  ) => {
    await write("tsconfig.json", JSON.stringify({ compilerOptions }))
    const config = await Resolver.loadResolverConfig({ workspaceRoot: root })
    const answers: Record<string, string> = {}
    for (const specifier of specifiers) {
      const edge = await Resolver.resolveSpecifier(config, view(), from, {
        specifier,
        dynamic: false,
        ...(mode === undefined ? {} : { mode })
      })
      answers[specifier] = edge.resolved ?? edge.packageName ?? edge.status
    }
    return answers
  }

  it("prefers a module suffix for files, extensionless files and directory indexes", async () => {
    for (
      const file of [
        "a.ts",
        "a.ios.ts",
        "b/index.ts",
        "b/index.ios.ts",
        "both.ts",
        "both/index.ios.ts",
        "c/index.ts",
        "plain.ts",
        "raw.ios",
        "script.js/index.ts"
      ]
    ) await write(`src/${file}`, "export {}\n")
    expect(
      await resolveAll({ moduleSuffixes: [".ios", ""] }, "src/entry.ts", undefined, [
        "./a",
        "./b",
        "./raw",
        "./plain",
        "./c",
        "./both",
        "./b/",
        "./script.js"
      ])
    ).toEqual({
      "./a": "src/a.ios.ts",
      "./b": "src/b/index.ios.ts",
      "./raw": "src/raw.ios",
      "./plain": "src/plain.ts",
      "./c": "src/c/index.ts",
      // A plain file wins over a suffixed index, and a script name never means a directory.
      "./both": "src/both.ts",
      "./b/": "src/b/index.ios.ts",
      "./script.js": "unresolved"
    })
  })

  it("leaves an alias unresolved when it names a directory outside the workspace", async () => {
    await write("src/entry.ts", "export {}\n")
    const beside = `${root}-beside`
    await Fs.mkdir(beside)
    try {
      const specifier = `@/../../${NodePath.basename(beside)}`
      expect(await resolveAll({ paths: { "@/*": ["./src/*"] } }, "src/entry.ts", undefined, [specifier])).toEqual({
        [specifier]: "unresolved"
      })
    } finally {
      await Fs.rm(beside, { recursive: true })
    }
  })

  it("finds a reference path with or without its extension, only inside the workspace", async () => {
    await write("src/ambient.d.ts", "declare const AMBIENT: string\n")
    expect(
      await resolveAll({}, "src/entry.ts", "triple-slash-path", [
        "./ambient.d.ts",
        "./ambient",
        "./absent",
        "/src/ambient.d.ts",
        "C:/ambient.d.ts",
        ".\\ambient.d.ts",
        "../../ambient.d.ts",
        ".."
      ])
    ).toEqual({
      "./ambient.d.ts": "src/ambient.d.ts",
      "./ambient": "src/ambient.d.ts",
      "./absent": "unresolved",
      "/src/ambient.d.ts": "unresolved",
      "C:/ambient.d.ts": "unresolved",
      ".\\ambient.d.ts": "unresolved",
      "../../ambient.d.ts": "unresolved",
      "..": "unresolved"
    })
  })

  it("finds type packages through declared roots, then installed packages", async () => {
    await write("types/types-field/package.json", JSON.stringify({ types: "lib/main.d.ts" }))
    await write("types/types-field/lib/main.d.ts", "")
    await write("types/typings-field/package.json", JSON.stringify({ types: 1, typings: "main.d.ts" }))
    await write("types/typings-field/main.d.ts", "")
    await write("types/no-field/package.json", "{}")
    await write("types/no-field/index.d.ts", "")
    await write("types/stale-field/package.json", JSON.stringify({ types: "gone.d.ts" }))
    await write("types/stale-field/index.d.ts", "")
    await write("types/malformed/package.json", "[")
    await write("types/malformed/index.d.ts", "")
    await write("types/single-file.d.ts", "")
    await write("node_modules/@types/typed/index.d.ts", "")
    await write("node_modules/own-types/index.d.ts", "")
    expect(
      await resolveAll({ typeRoots: ["./types"] }, "src/entry.ts", "triple-slash-types", [
        "types-field",
        "typings-field",
        "no-field",
        "stale-field",
        "malformed",
        "single-file",
        "typed",
        "own-types",
        "absent",
        "a/../../../outside",
        "./types-field"
      ])
    ).toEqual({
      "types-field": "types/types-field/lib/main.d.ts",
      "typings-field": "types/typings-field/main.d.ts",
      "no-field": "types/no-field/index.d.ts",
      "stale-field": "types/stale-field/index.d.ts",
      malformed: "types/malformed/index.d.ts",
      "single-file": "types/single-file.d.ts",
      typed: "@types/typed",
      "own-types": "own-types",
      absent: "unresolved",
      "a/../../../outside": "unresolved",
      "./types-field": "unresolved"
    })
  })

  it("overlays every declared root directory on the importing file", async () => {
    await write("generated/views/template.ts", "export {}\n")
    await write("third/views/late.ts", "export {}\n")
    await write("third/top.ts", "export {}\n")
    await write("generated/src/from-root.ts", "export {}\n")
    const rootDirs = ["./src", "./generated", "./third"]
    expect(await resolveAll({ rootDirs }, "src/views/entry.ts", undefined, ["./template", "./late", "./absent"]))
      .toEqual({
        "./template": "generated/views/template.ts",
        "./late": "third/views/late.ts",
        "./absent": "unresolved"
      })
    expect(await resolveAll({ rootDirs }, "src/entry.ts", undefined, ["./top", "../../outside"]))
      .toEqual({ "./top": "third/top.ts", "../../outside": "unresolved" })
    // A file under no root directory has nothing to overlay.
    expect(await resolveAll({ rootDirs }, "elsewhere/entry.ts", undefined, ["./top"])).toEqual({
      "./top": "unresolved"
    })
    expect(await resolveAll({ rootDirs: ["./", "./generated"] }, "src/entry.ts", undefined, ["./from-root"]))
      .toEqual({ "./from-root": "generated/src/from-root.ts" })
  })
})

describe("glob expansion", () => {
  it("walks a root module's globs without itself, installed packages or directories outside", async () => {
    const outside = await Fs.realpath(await Fs.mkdtemp(NodePath.join(Os.tmpdir(), "smthrs-resolver-outside-")))
    try {
      await Fs.writeFile(NodePath.join(outside, "secret.ts"), "export {}\n")
      for (
        const file of [
          "sibling.ts",
          "a/one.ts",
          "a/b/two.ts",
          "a/b/.hidden/three.ts",
          "node_modules/dep/index.ts",
          "exact.ts",
          "gone/four.ts"
        ]
      ) await write(file, "export {}\n")
      await Fs.symlink(outside, NodePath.join(root, "a/outside"))
      await Fs.symlink("nowhere", NodePath.join(root, "a/broken.ts"))
      await write(
        "main.ts",
        [
          `import.meta.glob("./*.ts")`,
          `import.meta.glob(["./a/**/*.ts", "./a/b/*.ts"])`,
          `import.meta.glob("./a/*/.hidden/*.ts")`,
          `import.meta.glob("./a/*/./two.ts")`,
          `import.meta.glob("./exact.ts")`,
          `import.meta.glob("./gone/**/*.ts")`,
          `import.meta.glob("./a/*/../one.ts")`
        ].join("\n")
      )
      // The directory goes away between its parent's listing and its own.
      const vanished = NodePath.join(root, "a/b/.hidden")
      const real = await closureOf("main.ts")
      expect(real).toEqual({
        files: ["a/b/.hidden/three.ts", "a/b/two.ts", "a/one.ts", "exact.ts", "gone/four.ts", "main.ts", "sibling.ts"],
        packages: [],
        unresolved: [],
        dynamic: ["./a/*/../one.ts"]
      })
      const raced = await closureOf("main.ts", {
        io: {
          ...SafeFs.defaultIo,
          realpath: (path) =>
            path === vanished ? Promise.reject(new Error("directory went away")) : SafeFs.defaultIo.realpath(path)
        }
      })
      expect(raced.files).toEqual(real.files.filter((path) => path !== "a/b/.hidden/three.ts"))
      const unlisted = await withFsPromise(
        "readdir",
        (list) =>
          ((path: string, options: never) =>
            path === vanished ? Promise.reject(new Error("directory went away")) : list(path, options)) as never,
        () => closureOf("main.ts")
      )
      expect(unlisted).toEqual(raced)
    } finally {
      await Fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("treats a stored glob without its patterns as dynamic", async () => {
    await write("main.ts", `import.meta.glob("./a/*.ts")\n`)
    await write("a/one.ts", "export {}\n")
    const rows = new Map<string, CachedResult>()
    const cache = {
      get: async (key: string) => rows.get(key) ?? null,
      put: async (key: string, row: CachedResult) => void rows.set(key, row)
    } as unknown as CacheStore
    expect((await closureOf("main.ts", { cache })).files).toEqual(["a/one.ts", "main.ts"])
    for (const [key, row] of rows) {
      const output = row.output as { digest: string; specifiers: ReadonlyArray<{ globPatterns?: unknown }> }
      rows.set(key, {
        ...row,
        output: { ...output, specifiers: output.specifiers.map(({ globPatterns: _, ...site }) => site) }
      })
    }
    expect(await closureOf("main.ts", { cache })).toMatchObject({ files: ["main.ts"], dynamic: ["./a/*.ts"] })
  })
})

describe("evidence from a compiler or a bundler", () => {
  const evidenceOf = (facts: Partial<Facts.ModuleEvidence>) =>
    Facts.buildModuleEvidence({ ...Facts.emptyEvidence(), ...facts })
  const from = "src/entry.ts"

  it("ignores facts about files the closure never reached", async () => {
    await write(from, "export {}\n")
    const unreached = "src/unreached.ts"
    expect(
      await closureOf(from, {
        evidence: evidenceOf({
          edges: [{ from: unreached, to: "dep", status: "package", kind: "vite-transform", verifiedClosed: true }],
          virtualModules: [{ from: unreached, id: "virtual:x", backingFiles: [], verifiedClosed: false }],
          unprovenDynamic: [{ from: unreached, specifier: "x", reason: "r", source: "vite-module-graph" }],
          diagnostics: [{ file: unreached, code: 2307, category: "error", message: "m", resolutionRelated: true }],
          resolvedSpecifiers: [{
            from: unreached,
            specifier: "x",
            status: "builtin",
            targets: [],
            verifiedClosed: true,
            source: "vite-module-graph"
          }]
        })
      })
    ).toEqual({ files: [from], packages: [], unresolved: [], dynamic: [] })
  })

  it("reports targets it cannot find or that escape, and takes packages and builtins without a specifier", async () => {
    await write(from, "export {}\n")
    const edge = (to: string, specifier?: string, status: "resolved-file" | "package" | "builtin" = "resolved-file") =>
      ({
        from,
        to,
        status,
        kind: "vite-transform",
        verifiedClosed: true,
        ...(specifier === undefined ? {} : { specifier })
      }) as const
    expect(
      await closureOf(from, {
        evidence: evidenceOf({
          edges: [
            edge("../outside.ts"),
            edge("../outside.ts", "@outside"),
            edge("src/gone.ts"),
            edge("src/gone.ts", "@gone"),
            edge("dep", undefined, "package"),
            edge("node:fs", undefined, "builtin")
          ],
          virtualModules: [{
            from,
            id: "\0virtual:y",
            specifier: "virtual:y",
            backingFiles: ["../outside.ts", "src/gone.ts"],
            verifiedClosed: false
          }]
        })
      })
    ).toEqual({
      files: [from],
      packages: ["dep"],
      unresolved: ["@gone", "src/gone.ts"],
      dynamic: ["../outside.ts", "@outside", "virtual:y"]
    })
  })

  it("closes an unresolved import only on a proof for that import", async () => {
    await write(
      from,
      [
        `import { open, type A } from "@open"`,
        `import "@typed"`,
        `export type Typed = import("@typed").T`,
        `import "@targetless"`,
        `import "@unnamed"`,
        `import "@virtual"`,
        `import "@builtin"`
      ].join("\n") + "\n"
    )
    const fact = (
      specifier: string,
      facts: Partial<Facts.ResolvedSpecifierFact> = {}
    ): Facts.ResolvedSpecifierFact => ({
      from,
      specifier,
      status: "builtin",
      targets: [],
      verifiedClosed: true,
      source: "typescript-compiler",
      ...facts
    })
    expect(
      await closureOf(from, {
        evidence: evidenceOf({
          edges: [{
            from,
            to: "src/gone.ts",
            specifier: "@evidence-only",
            status: "resolved-file",
            kind: "vite-transform",
            verifiedClosed: true
          }],
          virtualModules: [{ from, id: "v", specifier: "@virtual", backingFiles: [], verifiedClosed: false }],
          resolvedSpecifiers: [
            fact("@open", { verifiedClosed: false }),
            fact("@typed", { typeOnly: true }),
            fact("@targetless", { status: "resolved-file" }),
            fact("@evidence-only", { status: "resolved-file", targets: ["src/gone.ts"] }),
            fact("@unnamed", { status: "package" }),
            fact("@virtual"),
            fact("@builtin")
          ]
        })
      })
    ).toMatchObject({
      unresolved: ["@evidence-only", "@open", "@targetless", "@typed", "@unnamed", "@virtual"],
      dynamic: ["@virtual"]
    })
  })

  it("closes an aliased import only on the files the alias names", async () => {
    await write(from, `import "@app/view"\nimport "@app/absent"\nimport "@virtual"\nimport "@other"\n`)
    await write("src/view.ts", "export {}\n")
    expect(
      await closureOf(from, {
        evidence: evidenceOf({
          edges: [{ from, to: "src/view.ts", status: "resolved-file", kind: "vite-transform", verifiedClosed: true }],
          virtualModules: [{ from, id: "v", specifier: "@virtual", backingFiles: [], verifiedClosed: false }],
          viteAliases: [{ find: "@app", replacement: "src" }]
        })
      })
    ).toMatchObject({ files: [from, "src/view.ts"], unresolved: ["@app/absent", "@other", "@virtual"] })
  })
})

describe("compiler evidence in the cache", () => {
  it("labels a project without a tsconfig and collects again over a damaged entry", async () => {
    await write("src/entry.ts", `export * from "./part.js"\n`)
    await write("src/part.ts", "export const part = 1\n")
    const rows = new Map<string, CachedResult>()
    const cache = {
      get: async (key: string) => rows.get(key) ?? null,
      put: async (key: string, row: CachedResult) => void rows.set(key, row)
    } as unknown as CacheStore
    const compiled = () => [...rows].find(([, row]) => "evidence" in (row.output as object))!
    const first = await closureOf("src/entry.ts", { cache, compiler: true })
    const [key, row] = compiled()
    expect(row.label).toBe("tsconfig.json")
    // The entry still names its digest, but no longer the facts it was made from.
    const output = row.output as { readonly evidence: Facts.ModuleEvidence }
    rows.set(key, { ...row, output: { ...output, evidence: { ...output.evidence, sources: [] } } })
    expect(await closureOf("src/entry.ts", { cache, compiler: true })).toEqual(first)
    expect(compiled()[1].output).toEqual(row.output)
  })
})
