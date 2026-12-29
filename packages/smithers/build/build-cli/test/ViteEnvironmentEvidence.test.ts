import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  decodeModuleEvidence,
  fromViteModuleGraph,
  mergeEvidence,
  prioritizeByPrediction,
  targetMatchesCandidateStem,
  viteAliasCandidates,
  type ViteModuleGraphLike,
  type ViteModuleNodeLike
} from "../src/internal/ModuleEvidence.ts"
import { write } from "./helpers/WriteFile.ts"

describe("Vite environment evidence", () => {
  let root: string
  beforeAll(async () => {
    root = await Fs.realpath(await Fs.mkdtemp(Path.join(Os.tmpdir(), "smthrs-environments-")))
    for (const name of ["main", "browser", "server", "watch"]) {
      await write(root, `src/${name}.ts`, `export const runtime = "${name}"\n`)
    }
  })
  afterAll(async () => {
    if (root) await Fs.rm(root, { recursive: true, force: true })
  })

  const graph = (target: string): ViteModuleGraphLike => {
    const dependency = { id: "runtime", url: "/runtime", file: Path.join(root, target) }
    const source = {
      id: "entry",
      file: Path.join(root, "src/main.ts"),
      transformResult: { dynamicDeps: ["/runtime"] }
    }
    return {
      idToModuleMap: new Map<string, ViteModuleNodeLike>([["entry", source], ["runtime", dependency]]),
      urlToModuleMap: new Map([["/entry", source]])
    }
  }

  it("resolves the same URL and explicit import in both graphs, independent of graph order", () => {
    const browser = graph("src/browser.ts")
    const server = graph("src/server.ts")
    const collect = (first: ViteModuleGraphLike, second: ViteModuleGraphLike) =>
      fromViteModuleGraph({
        moduleGraph: first,
        environments: { shared: { moduleGraph: first }, separate: { moduleGraph: second }, idle: {} }
      }, {
        workspaceRoot: root,
        watchFiles: [{ from: "src/main.ts", file: "src/watch.ts" }],
        resolvedImports: [
          { from: "src/main.ts", specifier: "platform", resolvedId: "/runtime" },
          { from: "src/main.ts", specifier: "fs", resolvedId: "node:fs" }
        ]
      })
    const evidence = collect(browser, server)
    expect(collect(server, browser)).toEqual(evidence)
    expect(decodeModuleEvidence(evidence)).toEqual(evidence)
    for (const kind of ["vite-glob", "vite-alias"]) {
      expect(evidence.edges.filter((e) => e.kind === kind && e.status === "resolved-file").map((e) => e.to))
        .toEqual(["src/browser.ts", "src/server.ts"])
    }
    expect(evidence.edges.filter((e) => e.kind === "vite-plugin").map((e) => e.to)).toEqual(["src/watch.ts"])
    expect(evidence.resolvedSpecifiers.map((fact) => fact.targets)).toEqual([[], ["src/browser.ts"], ["src/server.ts"]])
    expect(evidence.virtualModules).toEqual([])
  })

  it("keeps environment-specific resolutions separate from fallback imports", () => {
    const evidence = fromViteModuleGraph({
      environments: {
        browser: { moduleGraph: graph("src/browser.ts") },
        ssr: { moduleGraph: { idToModuleMap: new Map() } }
      }
    }, {
      workspaceRoot: root,
      resolvedImports: [
        { from: "src/main.ts", specifier: "one", resolvedId: "runtime" },
        { from: "src/main.ts", specifier: "raw", resolvedId: "src/watch.ts?raw#asset" }
      ]
    })
    expect(evidence.virtualModules).toEqual([])
    expect(evidence.resolvedSpecifiers.map((item) => [item.specifier, item.targets])).toEqual([
      ["one", ["src/browser.ts"]],
      ["raw", ["src/watch.ts"]]
    ])
  })

  it("keeps explicit declarations without a graph and reports unresolved inputs", () => {
    const from = "src/main.ts"
    const evidence = fromViteModuleGraph({}, {
      workspaceRoot: root,
      configDigest: "config",
      aliases: [
        { find: /^src/, replacement: "src" },
        { find: "", replacement: "src" },
        { find: "external", replacement: "/@fs/outside" },
        { find: "outside", replacement: ".." },
        { find: "src", replacement: "src" }
      ],
      watchFiles: [{ from, file: "src/watch.ts" }, { from: "missing.ts", file: "src/watch.ts" }],
      resolvedImports: [
        { from, specifier: "unknown", resolvedId: "virtual:unknown" },
        { from, specifier: "./server", resolvedId: "src/server.ts" },
        { from: "missing.ts", specifier: "fs", resolvedId: "node:fs" }
      ]
    })
    expect(evidence.sources).toMatchObject([{ configDigest: "config" }])
    expect(evidence.viteAliases).toEqual([{ find: "src", replacement: "src" }])
    expect(evidence.edges.map((edge) => edge.to)).toEqual(["src/server.ts", "src/watch.ts"])
    expect(evidence.virtualModules).toMatchObject([{ from, id: "virtual:unknown", verifiedClosed: false }])
  })

  it("distinguishes backed virtual imports and scoped aliases from unverified or outside inputs", async () => {
    const outside = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smthrs-direct-"))
    try {
      await write(outside, "other.ts", "export const other = 1\n")
      const external = Path.join(outside, "other.ts")
      const from = "src/main.ts"
      const source = {
        file: Path.join(root, from),
        importedModules: [
          { file: Path.join(root, "src/browser.ts") },
          { file: external },
          { id: "?virtual" },
          { id: "node_modules/.pnpm" },
          { id: "node_modules/@incomplete" }
        ]
      }
      const evidence = fromViteModuleGraph({ idToModuleMap: new Map([["entry", source]]) }, {
        workspaceRoot: root,
        verifiedVirtualModules: new Map([["runtime", { verifiedClosed: true, backingFiles: ["src/watch.ts"] }]]),
        resolvedImports: [
          { from, specifier: "data", resolvedId: "node_modules/@team/data/index.js?raw" },
          { from, specifier: "runtime", resolvedId: "\0runtime" },
          { from, specifier: "outside", resolvedId: external }
        ]
      })
      expect(evidence.resolvedSpecifiers).toEqual([
        expect.objectContaining({ from, specifier: "data", status: "package", packageName: "@team/data" }),
        expect.objectContaining({ from, specifier: "runtime", status: "resolved-file", targets: ["src/watch.ts"] })
      ])
      expect(evidence.edges).toContainEqual(
        expect.objectContaining({ from, kind: "vite-transform", to: "src/browser.ts" })
      )
      expect(evidence.unprovenDynamic.map((item) => item.specifier).sort()).toEqual([external, "outside"].sort())
      expect(evidence.virtualModules.filter((item) => !item.verifiedClosed).map((item) => item.id).sort())
        .toEqual(["?virtual", "node_modules/.pnpm", "node_modules/@incomplete"])
    } finally {
      await Fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("tracks files, builtins and scoped packages through both direct and transform imports", () => {
    const packages = ["node_modules/@team/data/index.js", "node_modules/other/index.js"]
    const direct = { id: "node:path" }
    const source: ViteModuleNodeLike = {
      file: Path.join(root, "src/main.ts"),
      importedModules: [direct, direct, {}, { url: packages[0] }, { file: "src/main.ts" }],
      ssrTransformResult: {
        deps: ["node:path", "node:fs", "src/server.ts", "src/main.ts", packages[1]!],
        dynamicDeps: ["src/browser.ts"]
      }
    }
    const evidence = fromViteModuleGraph({ idToModuleMap: new Map([["entry", source]]) }, { workspaceRoot: root })
    expect(evidence.edges.map((edge) => [edge.to, edge.status, edge.kind])).toEqual([
      ["@team/data", "package", "vite-transform"],
      ["node:fs", "builtin", "vite-transform"],
      ["node:path", "builtin", "vite-transform"],
      ["other", "package", "vite-transform"],
      ["src/browser.ts", "resolved-file", "vite-glob"],
      ["src/server.ts", "resolved-file", "vite-transform"]
    ])
  })

  it("combines virtual module backing files and preserves an incomplete environment", async () => {
    const outside = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smthrs-outside-"))
    try {
      await write(outside, "other.ts", "export const outside = 1\n")
      const external = Path.join(outside, "other.ts")
      const virtual = "/@id/__x00__runtime"
      const makeGraph = (file: string, extra: ReadonlyArray<string>): ViteModuleGraphLike => {
        const plugin = {
          id: virtual,
          importedModules: [{ file }, { id: virtual }, ...extra.map((id) => ({ id }))]
        }
        const source = { file: Path.join(root, "src/main.ts"), importedModules: [plugin] }
        return { idToModuleMap: new Map<string, ViteModuleNodeLike>([["entry", source], [virtual, plugin]]) }
      }
      const browser = makeGraph("src/browser.ts", ["node_modules/dep/index.js"])
      const server = makeGraph("src/server.ts", [external])
      const options = {
        workspaceRoot: root,
        verifiedVirtualModules: new Map([["\0runtime", { verifiedClosed: true, backingFiles: ["src/watch.ts"] }]])
      }
      const single = fromViteModuleGraph(browser, options)
      expect(single.virtualModules).toMatchObject([{
        verifiedClosed: true,
        backingFiles: ["src/browser.ts", "src/watch.ts"]
      }])
      const both = fromViteModuleGraph(
        { moduleGraph: browser, environments: { ssr: { moduleGraph: server } } },
        options
      )
      expect(both.virtualModules).toMatchObject([{
        verifiedClosed: false,
        backingFiles: ["src/browser.ts", "src/server.ts", "src/watch.ts"],
        reason: "virtual module reaches files outside workspace"
      }])
      expect(both.unprovenDynamic).toMatchObject([{ specifier: external }])
      expect(both.edges).toContainEqual(expect.objectContaining({ status: "package", to: "dep", kind: "vite-plugin" }))
    } finally {
      await Fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("keeps incomplete virtual backing and unresolved transform dependencies visible", async () => {
    const from = Path.join(root, "src/main.ts")
    const outside = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smthrs-vite-root-"))
    try {
      await write(outside, "external.ts", "export const external = 1\n")
      const file = Path.join(outside, "external.ts")
      const source = {
        file: from,
        transformResult: { deps: [file], dynamicDeps: [file, "/@id/runtime"] }
      }
      const evidence = fromViteModuleGraph({ idToModuleMap: new Map([[from, source]]) }, {
        workspaceRoot: root,
        viteRoot: outside,
        watchFiles: [{ from, file: Path.join(root, "src") }],
        resolvedImports: [{ from, specifier: "external", resolvedId: file }],
        verifiedVirtualModules: new Map([["runtime", {
          backingFiles: [Path.join(root, "src/server.ts"), "src/missing.ts"],
          verifiedClosed: true
        }]])
      })
      expect(evidence.sources).toMatchObject([{ root: "." }])
      expect(evidence.virtualModules).toMatchObject([{
        id: "/@id/runtime",
        backingFiles: ["src/server.ts"],
        verifiedClosed: false,
        reason: "declared virtual module backing file is missing or escapes workspace"
      }])
      expect(evidence.resolvedSpecifiers).toEqual([])
      expect(evidence.unprovenDynamic).toHaveLength(4)
      expect(evidence.unprovenDynamic).toEqual(expect.arrayContaining([
        expect.objectContaining({ specifier: file, reason: "unproven dynamic transform dependency" }),
        expect.objectContaining({ specifier: file, reason: "vite module resolves outside workspace" }),
        expect.objectContaining({ specifier: "external", reason: "vite module resolves outside workspace" }),
        expect.objectContaining({ reason: "plugin watch file is missing or escapes workspace" })
      ]))
    } finally {
      await Fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("reports workspace imports and plugin packages reached through URL-only virtual nodes", () => {
    const virtual = {
      url: "virtual:outer",
      ssrImportedModules: [
        { file: "virtual:inner", importedModules: [{ id: "node_modules/tool/index.js" }] },
        { url: "virtual:other", importedModules: [{ file: "src/browser.ts" }] },
        { id: "node:fs" }
      ]
    }
    const source = {
      file: Path.join(root, "src/main.ts"),
      importedModules: [virtual],
      transformResult: { deps: ["src/server.ts"] }
    }
    const result = fromViteModuleGraph({ idToModuleMap: new Map([["entry", source]]) }, {
      workspaceRoot: root,
      verifiedVirtualModules: new Map([["virtual:outer", { verifiedClosed: false, backingFiles: [], reason: "open" }]])
    })
    expect(result.virtualModules).toMatchObject([{
      id: "virtual:outer",
      backingFiles: ["src/browser.ts"],
      verifiedClosed: false,
      reason: "open"
    }])
    expect(result.edges.map((e) => [e.to, e.kind, e.verifiedClosed])).toEqual([
      ["src/browser.ts", "vite-plugin", false],
      ["src/server.ts", "vite-transform", true],
      ["tool", "vite-plugin", false]
    ])
  })

  it("resolves the path spellings a dev server gives a module", async () => {
    await write(root, "node_modules/tool/index.js", "export {}\n")
    await Fs.symlink("../node_modules/tool/index.js", Path.join(root, "src/linked.js"))
    const nameless: ViteModuleNodeLike = {}
    const source = {
      file: Path.join(root, "src/main.ts"),
      importedModules: [{ url: "virtual:shell", importedModules: [nameless] }],
      transformResult: {
        deps: [
          `/@fs${Path.join(root, "src/browser.ts")}`,
          // Absolute to the server, relative to its root.
          "/src/server.ts",
          // A link into an installed package is that package, not a workspace file.
          "/src/linked.js",
          // The file itself is no edge.
          "/src/main.ts"
        ]
      }
    }
    const result = fromViteModuleGraph({ idToModuleMap: new Map([["entry", source]]) }, { workspaceRoot: root })
    expect(result.edges.map((e) => [e.to, e.status, e.kind])).toEqual([
      ["src/browser.ts", "resolved-file", "vite-transform"],
      ["src/server.ts", "resolved-file", "vite-transform"],
      ["tool", "package", "vite-transform"]
    ])
    expect(result.virtualModules.map((virtual) => [virtual.id, virtual.backingFiles])).toEqual([["virtual:shell", []]])
  })

  it("matches aliases on path segments, preserving candidate order", () => {
    const aliases = [{ find: "@", replacement: "src" }, { find: "@/", replacement: "" }]
    expect(viteAliasCandidates(aliases, "@")).toEqual(["src"])
    expect(viteAliasCandidates(aliases, "@/lib")).toEqual(["src/lib", "lib"])
    expect(viteAliasCandidates(aliases, "@team/lib")).toEqual([])
    expect(viteAliasCandidates(aliases, "@/../../lib")).toEqual([])
    expect(viteAliasCandidates(aliases, "@/..")).toEqual(["."])
  })

  it("matches candidate paths without conflating neighboring modules", () => {
    expect(targetMatchesCandidateStem("src/lib", "src/lib")).toBe(true)
    expect(targetMatchesCandidateStem("file.js", "file.tsx")).toBe(true)
    expect(targetMatchesCandidateStem("file.mjs", "file.ts")).toBe(false)
    expect(targetMatchesCandidateStem("src.v2/lib", "src.v2/lib.vibe")).toBe(true)
    expect(targetMatchesCandidateStem("src/", "src/index.ts")).toBe(true)
    expect(targetMatchesCandidateStem("", "index.d.ts")).toBe(true)
    expect(targetMatchesCandidateStem("src", "src2/index.ts")).toBe(false)
  })
})

it("keeps an empty trace distinct from a prediction and never drops a required check", () => {
  const empty = mergeEvidence([])
  expect(decodeModuleEvidence(empty)).toEqual(empty)
  expect(empty.sources).toEqual([])
  const checks = [{ label: "missing" }, { label: "first" }, { label: "second" }]
  expect(prioritizeByPrediction(checks, undefined)).toBe(checks)
  const prediction = {
    kind: "prediction" as const,
    model: "recent runs",
    scores: [
      { label: "first", score: 2 },
      { label: "second", score: 2 },
      { label: "second", score: 4 },
      { label: "missing", score: Number.NaN },
      { label: "unknown", score: 5 }
    ]
  }
  expect(prioritizeByPrediction([], prediction)).toEqual([])
  expect(prioritizeByPrediction(checks, prediction)).toEqual([checks[1], checks[2], checks[0]])
})
