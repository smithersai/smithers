import { describe, expect, it } from "vitest"
import { bunGraph, type BunGraphCache } from "../../src/predictive/BunGraph.ts"
import { contentFingerprint, type LiveDependencyCacheData } from "../../src/predictive/DependencyCache.ts"

const graph = (files: Record<string, string>, cache?: BunGraphCache) => bunGraph(new Map(Object.entries(files)), cache)

describe("Bun test import distances", () => {
  it("discovers test suffixes and computes the shortest path from any edit through cycles and re-exports", () => {
    const { tests, affected } = graph({
      "z_spec.mjs": "require('./a'); require('./shared/index.js')",
      "b-test.ts": "",
      "a_test.tsx": "import { value } from './a'",
      "nested/b.test.jsx": "await import('../a.ts?query')",
      "c.spec.cjs": "require('./shared')",
      "node_modules/a/ignored.test.ts": "",
      "a.ts": "export * from './shared'",
      "shared/index.ts": "import '../a'; export const value = 1"
    })
    expect(tests).toEqual(["a_test.tsx", "c.spec.cjs", "nested/b.test.jsx", "z_spec.mjs"])
    expect(Object.fromEntries(affected(["shared/index.ts"]))).toEqual({
      "a_test.tsx": 2,
      "c.spec.cjs": 1,
      "nested/b.test.jsx": 2,
      "z_spec.mjs": 1
    })
    expect(Object.fromEntries(affected(["shared/index.ts", "a.ts", "c.spec.cjs", "a.ts"]))).toEqual({
      "a_test.tsx": 1,
      "c.spec.cjs": 0,
      "nested/b.test.jsx": 1,
      "z_spec.mjs": 1
    })
    expect(affected([]).size).toBe(0)
  })

  it("leaves unknown imports, commented imports and type-only edges out without widening the selection", () => {
    const { affected } = graph({
      "unit.test.ts": `import 'bun:test'
        import type { A } from './types'
        // import './ignored'
        import(name)
        import('./missing')
        import '#other'
        import './sample.json'`,
      "types.ts": "",
      "ignored.ts": "",
      "sample.json": "{}"
    })
    expect(affected(["types.ts", "ignored.ts", "missing.ts", "other.ts"]).size).toBe(0)
    expect(affected(["sample.json"]).get("unit.test.ts")).toBe(1)
  })

  it("resolves workspace exports, scoped import conditions and wildcard priority without fixture shadowing", () => {
    const { affected } = graph({
      "lib/package.json": JSON.stringify({
        name: "@demo/core",
        exports: {
          ".": "./src/main.js",
          "./*": "./src/*",
          "./v1/*": "./src/new/*",
          "./v1/*.js": "./src/stable/*.ts",
          "./blocked": null
        },
        imports: { "#db": { workerd: "./w", bun: "./b", default: "./n" } }
      }),
      "fixtures/lib/package.json": "{\"name\":\"@demo/core\"}",
      "lib/src/main.ts": "import '#db'",
      "lib/w.ts": "",
      "lib/b.ts": "",
      "lib/n.ts": "",
      "lib/src/blocked.ts": "",
      "lib/src/v1/read.ts": "",
      "lib/src/new/read.ts": "",
      "lib/src/stable/read.ts": "",
      "test/load.test.ts": "import '@demo/core'; import '@demo/core/v1/read.js'; import '@demo/core/blocked'"
    })
    expect(affected(["lib/b.ts"]).get("test/load.test.ts")).toBe(2)
    expect(affected(["lib/src/stable/read.ts"]).get("test/load.test.ts")).toBe(1)
    expect(affected(["lib/w.ts", "lib/n.ts", "lib/src/v1/read.ts", "lib/src/new/read.ts", "lib/src/blocked.ts"]).size)
      .toBe(0)
  })

  it("handles simple and conditional package entry points and missing manifest data", () => {
    const files: Record<string, string> = {
      "package.json": "{}",
      "demo.test.ts": "import 'a'; import 'b'; import 'c'; import 'd'; import 'e'; import 'f'; import 'g'; import 'h'",
      "bad/package.json": "false",
      "a/package.json": "{\"name\":\"a\",\"module\":\"source.ts\"}",
      "b/package.json": "{\"name\":\"b\",\"main\":\"source.js\"}",
      "c/package.json": "{\"name\":\"c\",\"exports\":{\"import\":\"./source.ts\"}}",
      "d/package.json": "{\"name\":\"d\",\"exports\":{\"node\":\"./source.ts\"}}",
      "e/package.json": "{\"name\":\"e\",\"exports\":{\"default\":\"./source.ts\"}}",
      "f/package.json": "{\"name\":\"f\",\"exports\":{\"require\":\"./source.ts\"}}",
      "g/package.json": "{\"name\":\"g\",\"exports\":\"./source.ts\"}",
      "h/package.json": "{\"name\":\"h\"}",
      "h/index.ts": ""
    }
    for (const pkg of "abcdefg") files[pkg + "/source.ts"] = ""
    const { affected } = graph(files)
    for (const path of Object.keys(files).filter((f) => f.includes("/") && f.endsWith(".ts"))) {
      expect(affected([path]).get("demo.test.ts")).toBe(1)
    }
  })

  it("uses the closest tsconfig, trying each path then baseUrl, without leaking between projects", () => {
    const { affected } = graph({
      "tsconfig.json": "{ \"compilerOptions\": { \"paths\": { \"@/*\": [\"./root/*\"], }, }, }",
      "root/a.ts": "",
      "root.test.mts": "import '@/a'",
      "pkg/test/unit.spec.ts": "import '@/a'; import 'lib'; import 'external'",
      "pkg/tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: "src", paths: { "@/*": ["missing/*", "nested/*"] } }
      }),
      "pkg/src/nested/a.ts": "",
      "pkg/src/lib.ts": ""
    })
    expect([...affected(["root/a.ts"])]).toEqual([["root.test.mts", 1]])
    expect([...affected(["pkg/src/nested/a.ts"])]).toEqual([["pkg/test/unit.spec.ts", 1]])
    expect([...affected(["pkg/src/lib.ts"])]).toEqual([["pkg/test/unit.spec.ts", 1]])
  })

  it("scopes implicit preloads to the nearest bunfig and tracks their transitive imports", () => {
    const { affected } = graph({
      "bunfig.toml": "preload = \"./global.ts\"",
      "global.ts": "",
      "a.test.ts": "",
      "pkg/bunfig.toml": "[test]\npreload = [\n './test/setup.ts', 'external',\n]\n[install]\npreload = './ignored'",
      "pkg/ignored.ts": "",
      "pkg/test/unit.test.js": "",
      "pkg/test/setup.ts": "import './db'",
      "pkg/test/db.ts": ""
    })
    expect([...affected(["global.ts"])]).toEqual([["a.test.ts", 1]])
    expect([...affected(["pkg/bunfig.toml"])]).toEqual([["pkg/test/unit.test.js", 1]])
    expect([...affected(["pkg/test/db.ts"])]).toEqual([["pkg/test/unit.test.js", 2]])
    expect(affected(["pkg/ignored.ts"]).size).toBe(0)
  })

  it("keeps only active source-free syntax between processes and re-resolves moves and edits", () => {
    const syntaxByFingerprint: LiveDependencyCacheData["syntaxByFingerprint"] = new Map()
    const persisted = { syntaxByFingerprint, contentFingerprint }
    const files = new Map([
      ["run.test.ts", "import './target'"],
      ["target.ts", "const payload = 'private-contents'"]
    ])
    const first = bunGraph(files, undefined, persisted)
    expect(first).toMatchObject({ syntaxHits: 0, syntaxMisses: 2 })
    expect(JSON.stringify([...syntaxByFingerprint])).not.toContain("private-contents")
    files.set("target/index.ts", files.get("target.ts")!)
    files.delete("target.ts")
    const moved = bunGraph(files, undefined, persisted)
    expect(moved).toMatchObject({ syntaxHits: 2, syntaxMisses: 0 })
    expect(moved.affected(["target/index.ts"]).get("run.test.ts")).toBe(1)
    files.set("run.test.ts", "import '#external'")
    files.set("package.json", "{}")
    const edited = bunGraph(files, undefined, persisted)
    expect(edited).toMatchObject({ syntaxHits: 0, syntaxMisses: 1 })
    expect([...syntaxByFingerprint.keys()]).toEqual([contentFingerprint("import '#external'")])
  })

  it("reuses syntax but re-resolves unedited importers when files appear, disappear or move", () => {
    const cache: BunGraphCache = new Map()
    const files = { "a.test.ts": "import './foo'", "foo/index.ts": "", "unused.ts": "" }
    const first = graph(files, cache)
    const parsed = cache.get("a.test.ts")
    expect([...cache.keys()]).toEqual(["a.test.ts", "foo/index.ts"])
    const next = graph({ ...files, "foo.ts": "" }, cache)
    expect(cache.get("a.test.ts")).toBe(parsed)
    expect(next.affected(["foo/index.ts"]).size).toBe(0)
    expect(next.affected(["foo.ts"]).get("a.test.ts")).toBe(1)
    const last = graph({ ...files, "a.test.ts": "import './unused'" }, cache)
    expect([...last.affected(["unused.ts"])]).toEqual([["a.test.ts", 1]])
    expect(first.affected(["foo/index.ts"]).get("a.test.ts")).toBe(1)
  })

  it("resolves reads against the runner and keeps bare imports and directories distinct", () => {
    const files = new Map([
      ["pkg/package.json", "{}"],
      ["index.ts", ""],
      ["data.json", "{}"],
      [
        "pkg/a.test.ts",
        `
        fs.readFileSync("data.json")
        path.join(__dirname, "../absent.json")
        path.resolve(__dirname, "..")
      `
      ],
      ["root.test.ts", "import 'data.json'; path.join(__dirname, '../escape.json')"]
    ])
    const bun = bunGraph(files)
    expect(bun.affected(["data.json", "index.ts", "escape.json"]).size).toBe(0)
    expect(bun.affected(["pkg/data.json"]).get("pkg/a.test.ts")).toBe(1)
    expect(bun.affected(["absent.json"]).get("pkg/a.test.ts")).toBe(1)
    const jest = bunGraph(files, undefined, undefined, ["pkg/a.test.ts"])
    expect(jest.affected(["data.json"]).get("pkg/a.test.ts")).toBe(1)
    expect(jest.affected(["pkg/data.json"]).size).toBe(0)
  })

  it("reuses warm resolution across mutable snapshots while strictly invalidating edits, probes, configs and suites", () => {
    const cache: BunGraphCache = new Map()
    const files = new Map<string, string>([
      ["bunfig.toml", "preload = './setup'"],
      ["setup/index.ts", ""],
      ["pkg/package.json", "{\"name\":\"dup\"}"],
      ["alt/package.json", "{\"name\":\"dup\"}"],
      ["pkg/index.ts", ""],
      ["alt/index.ts", ""],
      ["a.test.ts", "import 'dup'; import './dep'"],
      ["dep.ts", "export const v = 1"],
      ["unused.ts", "export const u = 1"]
    ])
    const first = bunGraph(files, cache)
    expect(first.affected(["alt/index.ts"]).get("a.test.ts")).toBe(1)
    files.set("unused.ts", "export const u = 2")
    files.set("note.txt", "hi")
    expect(bunGraph(files, cache)).toMatchObject({ syntaxMisses: 0 })
    files.set("dep.ts", "export const v = 2")
    expect(bunGraph(files, cache)).toMatchObject({ syntaxMisses: 1 })
    files.set("pkg/package.json", "{\"name\":\"dup\",\"version\":\"1.0.1\"}")
    expect(bunGraph(files, cache)).toMatchObject({ syntaxMisses: 0 })
    files.set("a.test.ts", "import 'dup'; import './unused'")
    expect(bunGraph(files, cache).affected(["unused.ts"]).get("a.test.ts")).toBe(1)
    files.set("setup.ts", "")
    const withPreload = bunGraph(files, cache)
    expect([withPreload.affected(["setup.ts"]).get("a.test.ts"), withPreload.affected(["setup/index.ts"]).size])
      .toEqual([1, 0])
    const pkgJson = files.get("pkg/package.json")!
    files.delete("pkg/package.json")
    files.set("pkg/package.json", pkgJson)
    expect(bunGraph(files, cache).affected(["pkg/index.ts"]).get("a.test.ts")).toBe(1)
    files.set("sub/package.json", "{}")
    expect(bunGraph(files, cache).affected(["pkg/index.ts"]).get("a.test.ts")).toBe(1)
    files.delete("alt/package.json")
    files.set("extra.test.ts", "import './dep'")
    expect(bunGraph(files, cache).tests).toEqual(["a.test.ts", "extra.test.ts"])
    files.delete("extra.test.ts")
    expect(bunGraph(files, cache).tests).toEqual(["a.test.ts"])
    const jest1 = bunGraph(files, cache, undefined, ["a.test.ts"])
    expect(bunGraph(files, cache, undefined, ["a.test.ts"]).tests).toEqual(["a.test.ts"])
    expect(bunGraph(files, cache, undefined, ["a.test.ts", "dep.ts"]).tests).toEqual(["a.test.ts", "dep.ts"])
    cache.clear()
    expect(bunGraph(files, cache).affected(["pkg/index.ts"]).get("a.test.ts")).toBe(1)
    expect([
      jest1.affected(["pkg/index.ts"]).get("a.test.ts"),
      first.affected(["alt/index.ts"]).get("a.test.ts"),
      first.affected(["setup/index.ts"]).get("a.test.ts")
    ]).toEqual([1, 1, 1])
  })

  it("accepts prefilled syntax and rechecks imports after reading a persisted cache", () => {
    const prefilled: BunGraphCache = new Map([["a.test.ts", { source: "import './b'", imports: ["./b"] }]])
    const small = new Map([["a.test.ts", "import './b'"], ["b.ts", ""]])
    expect(bunGraph(small, prefilled)).toMatchObject({ syntaxHits: 1, syntaxMisses: 1 })
    const persisted = { syntaxByFingerprint: new Map(), contentFingerprint }
    expect(bunGraph(small, prefilled, persisted)).toMatchObject({ syntaxHits: 0, syntaxMisses: 2 })
    expect(bunGraph(small, prefilled).affected(["b.ts"]).get("a.test.ts")).toBe(1)
  })

  it("preserves exact file reads across branch switches, including data outside the source snapshot", () => {
    const cache: BunGraphCache = new Map()
    const unit = "pkg/t.test.ts"
    const original = `
      const base = __dirname
      const get = rel => fs.readFileSync(path.join(base, rel))
      get("expected.json")
      fs.readFileSync("fixtures/input.txt")
      import "unrelated"
    `
    const files = new Map([[unit, original], ["pkg/package.json", "{}"], ["unrelated", ""]])
    const first = bunGraph(files, cache)
    expect(first.affected(["pkg/expected.json"]).get(unit)).toBe(1)
    expect(first.affected(["pkg/fixtures/input.txt"]).get(unit)).toBe(1)
    expect(first.affected(["unrelated", "fixtures/input.txt"]).size).toBe(0)
    files.set(unit, "import './new'")
    expect(bunGraph(files, cache).affected(["pkg/expected.json"]).size).toBe(0)
    files.set(unit, original)
    expect(bunGraph(files, cache).syntaxMisses).toBe(0)
    const jest = bunGraph(files, cache, undefined, [unit])
    expect(jest.affected(["fixtures/input.txt"]).get(unit)).toBe(1)
    expect(jest.affected(["pkg/fixtures/input.txt"]).size).toBe(0)
    expect(first.affected(["pkg/expected.json"]).get(unit)).toBe(1)
  })

  it("can evict replaced syntax without changing the reachable tests", () => {
    const cache: BunGraphCache = new Map()
    for (let i = 0; i < 131; i++) {
      const result = graph({ "t.test.ts": "import './x' // " + i, "x.ts": "" }, cache)
      expect(result.affected(["x.ts"]).get("t.test.ts")).toBe(1)
    }
    expect(graph({ "t.test.ts": "import './x' // 0", "x.ts": "" }, cache).syntaxMisses).toBe(1)
  })
})
