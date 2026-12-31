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
})
