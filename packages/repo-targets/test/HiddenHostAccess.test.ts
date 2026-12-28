import { describe, expect, it } from "vitest"
import { hiddenHostAccess } from "../src/HiddenHostAccess.ts"

/** Every module the platform rule governs here: a workspace package's. */
const workspace = (module: string): boolean => module.startsWith("packages/")

/** One line per finding: `<line> <kind> <module> <access>`. */
const findings = (code: string, governed: (module: string) => boolean = () => false): ReadonlyArray<string> =>
  hiddenHostAccess(code, governed).map((access) => `${access.line} ${access.kind} ${access.module} ${access.call}`)

/**
 * The shape esbuild emitted for `packages/smithers/flows/sandbox/src/internal/execHandles.ts`
 * when it loaded Node's collector through an optional `getBuiltinModule` call, out of the
 * bundler's sight and past the old gate.
 */
const execHandles = [
  "// packages/smithers/flows/sandbox/src/internal/execHandles.ts",
  "var exposeCollector = (runtime = globalThis, host = globalThis.process) => {",
  "  const bun = Reflect.get(runtime, \"Bun\");",
  "  const builtin = (id) => host?.getBuiltinModule?.(id);",
  "  const v8 = builtin(\"node:v8\");",
  "  if (v8 === void 0) return () => void 0;",
  "  v8.setFlagsFromString(\"--expose-gc\");",
  "  return builtin(\"node:vm\").runInNewContext(\"gc\");",
  "};"
].join("\n")

describe("hiddenHostAccess", () => {
  it("keeps the module boundary across ordinary column-zero comments", () => {
    const bundle = [
      "// packages/foo/src/bar.ts",
      "// TODO",
      "// @ts-expect-error",
      "// prettier-ignore",
      "// https://example.test/doc.js",
      "process.env.SECRET;",
      "const type = 'node:fs';",
      "// node_modules/third-party/index.js",
      "process?.getBuiltinModule?.('node:fs');"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "6 ambient-global packages/foo/src/bar.ts process",
      "7 host-module packages/foo/src/bar.ts 'node:fs'"
    ])
  })

  it("does not take a module's own text for the start of another module", () => {
    const marker = "// node_modules/dep/index.js"
    const bundle = [
      "// packages/foo/src/bar.ts",
      "var banner = `",
      marker,
      "`;",
      "process.env.A;",
      "function host() {",
      marker,
      "  return process.env.B;",
      "}",
      "/*",
      marker,
      "*/",
      `process.env.C; ${marker}`,
      "// @license see packages/x/index.js",
      "process.env.D;"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual(
      [5, 8, 13, 15].map((line) => `${line} ambient-global packages/foo/src/bar.ts process`)
    )
  })

  it("reads a module path that holds a space, and a marker with no statement after it", () => {
    const bundle = [
      "// packages/foo/src/bar.ts",
      "// node_modules/a b/index.js",
      "process.cwd();",
      "// packages/foo bar/src/baz.ts",
      "process.pid;",
      "// a sentence about src",
      "// entry.ts",
      "process.pid;",
      "// packages/last/src/empty.ts"
    ].join("\r\n")
    expect(findings(bundle, workspace)).toEqual([
      "5 ambient-global packages/foo bar/src/baz.ts process"
    ])
  })

  it("reports the dynamic import that let @smthrs/sandbox carry Node-only jj past the browser gate", () => {
    // The shape esbuild emitted for `packages/smithers/flows/sandbox/src/SandboxMerge/HostAdapter.ts`.
    const bundle = [
      "// packages/smithers/flows/sandbox/src/SandboxMerge/HostAdapter.ts",
      "var adapter = \"@smthrs/jj/node/NodeJj\";",
      "var loadHostAdapter = makeHostAdapterLoader(() => import(adapter));"
    ].join("\n")
    expect(findings(bundle)).toEqual([
      "3 dynamic-import packages/smithers/flows/sandbox/src/SandboxMerge/HostAdapter.ts import(adapter)"
    ])
  })

  it("reports require with an expression, under either name esbuild gives it", () => {
    const bundle = ["const a = require(name);", "const b = __require(`${name}`);"].join("\n")
    expect(findings(bundle)).toEqual(["1 require  require(name)", "2 require  __require(`${name}`)"])
  })

  it("passes imports and requires the bundler resolves", () => {
    const bundle = [
      "import(\"./chunk.js\");",
      "import(`./chunk.js`);",
      "require(\"./module.js\");",
      "__require(\"./module.js\");",
      "other(name);",
      "factory()(name);"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([])
  })

  it("reports a getBuiltinModule call that needs the host, and names its module", () => {
    const bundle = [
      "// node_modules/one/a.js",
      "const gc = () => process.getBuiltinModule(\"node:v8\");",
      "// node_modules/two/b.js",
      "const fs = process?.getBuiltinModule(\"node:fs\");"
    ].join("\n")
    expect(findings(bundle)).toEqual([
      "2 builtin node_modules/one/a.js process.getBuiltinModule(\"node:v8\")",
      "4 builtin node_modules/two/b.js process?.getBuiltinModule(\"node:fs\")"
    ])
  })

  it("passes feature detection in a module the platform rule does not govern, such as a dependency's", () => {
    const bundle = [
      "// node_modules/effect/dist/internal/effect.js",
      "const util = globalThis.process?.getBuiltinModule?.(\"node:util\");",
      "function append(node) { try { node.getBuiltinModule(\"node:fs\").appendFileSync(f, v) } catch {} }",
      "const env = typeof process === \"undefined\" ? {} : process.env;"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([])
  })

  it("reports a dependency's required getBuiltinModule call in try/finally without a catch", () => {
    const bundle = [
      "// node_modules/dep/index.js",
      "try {",
      "  process.getBuiltinModule(\"node:fs\");",
      "  process?.getBuiltinModule?.(\"node:util\");",
      "} finally { cleanup() }"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "3 builtin node_modules/dep/index.js process.getBuiltinModule(\"node:fs\")"
    ])
  })

  it("recognizes an outer catch around a dependency's try/finally", () => {
    const bundle = [
      "// node_modules/dep/index.js",
      "try {",
      "  try { process.getBuiltinModule(\"node:fs\") } finally { cleanup() }",
      "} catch {}"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([])
  })

  it("does not count a try block outside the function that makes the call", () => {
    const bundle = [
      "try {",
      "  later = () => process.getBuiltinModule(\"node:vm\")",
      "} catch {}",
      "try { ok() } catch { process.getBuiltinModule(\"node:os\") }"
    ].join("\n")
    expect(findings(bundle)).toEqual([
      "2 builtin  process.getBuiltinModule(\"node:vm\")",
      "4 builtin  process.getBuiltinModule(\"node:os\")"
    ])
  })

  it("reports every host access the old gate let through in execHandles.ts, once the platform rule governs it", () => {
    const module = "packages/smithers/flows/sandbox/src/internal/execHandles.ts"
    expect(findings(execHandles)).toEqual([])
    expect(findings(execHandles, workspace)).toEqual([
      `2 ambient-global ${module} globalThis.process`,
      `3 ambient-global ${module} Reflect.get(runtime, "Bun")`,
      `4 builtin ${module} host?.getBuiltinModule?.(id)`,
      `5 host-module ${module} "node:v8"`,
      `8 host-module ${module} "node:vm"`
    ])
  })

  it("reports every getBuiltinModule call in a governed module, feature detection or not", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "const util = globalThis.process?.getBuiltinModule?.(id);",
      "function append(node) { try { node.getBuiltinModule(id) } catch {} }",
      "function load({ getBuiltinModule: get }) { return get?.(id) }",
      "export const pass = [host.getBuiltinModule, host[\"getBuiltinModule\"](id)];"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "2 ambient-global packages/lib/src/a.ts globalThis.process",
      "2 builtin packages/lib/src/a.ts globalThis.process?.getBuiltinModule?.(id)",
      "3 builtin packages/lib/src/a.ts node.getBuiltinModule(id)",
      "4 builtin packages/lib/src/a.ts getBuiltinModule: get",
      "5 builtin packages/lib/src/a.ts host.getBuiltinModule",
      "5 builtin packages/lib/src/a.ts host[\"getBuiltinModule\"](id)"
    ])
  })

  it("reports a dependency's getBuiltinModule call however it names the function", () => {
    const bundle = [
      "// node_modules/dep/index.js",
      "process[\"getBuiltinModule\"](\"fs\");",
      "(process.getBuiltinModule)(\"os\");",
      "const { getBuiltinModule } = process; getBuiltinModule(\"fs\");",
      "const load = process.getBuiltinModule; load(\"vm\");",
      "load?.(\"v8\"); try { getBuiltinModule(\"net\") } catch {}",
      "function pass(getBuiltinModule, other) { getBuiltinModule(\"a\"); other(\"b\"); return process[\"cwd\"]() }",
      "let later; later(\"c\"); undeclared(\"d\");"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "2 builtin node_modules/dep/index.js process[\"getBuiltinModule\"](\"fs\")",
      "3 builtin node_modules/dep/index.js (process.getBuiltinModule)(\"os\")",
      "4 builtin node_modules/dep/index.js getBuiltinModule(\"fs\")",
      "5 builtin node_modules/dep/index.js load(\"vm\")"
    ])
  })

  it("reports a governed module's reads of the ambient process, Bun and Deno globals", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "const home = process.env.HOME;",
      "const bun = typeof Bun !== \"undefined\";",
      "const deno = Deno.env;",
      "const pid = globalThis.process?.pid;",
      "const runtime = globalThis[\"Bun\"];",
      "const reflected = Reflect.get(globalThis, \"Deno\");",
      "const carried = { process };"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "2 ambient-global packages/lib/src/a.ts process",
      "3 ambient-global packages/lib/src/a.ts Bun",
      "4 ambient-global packages/lib/src/a.ts Deno",
      "5 ambient-global packages/lib/src/a.ts globalThis.process",
      "6 ambient-global packages/lib/src/a.ts globalThis[\"Bun\"]",
      "7 ambient-global packages/lib/src/a.ts Reflect.get(globalThis, \"Deno\")",
      "8 ambient-global packages/lib/src/a.ts process"
    ])
  })

  it("reports a host global read off any name of the global object", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "global.process.env.HOME; self.Bun; window[\"Deno\"]; (globalThis).process;",
      "globalThis.self.process; self[\"global\"].Bun;",
      "\"Bun\" in globalThis; Object.getOwnPropertyDescriptor(global, \"process\"); Reflect.has(self, \"Deno\");",
      "let runtime; ({ process: runtime } = globalThis); ({ \"Bun\": runtime, crypto: runtime } = (self));"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "2 ambient-global packages/lib/src/a.ts global.process",
      "2 ambient-global packages/lib/src/a.ts self.Bun",
      "2 ambient-global packages/lib/src/a.ts window[\"Deno\"]",
      "2 ambient-global packages/lib/src/a.ts (globalThis).process",
      "3 ambient-global packages/lib/src/a.ts globalThis.self.process",
      "3 ambient-global packages/lib/src/a.ts self[\"global\"].Bun",
      "4 ambient-global packages/lib/src/a.ts \"Bun\" in globalThis",
      "4 ambient-global packages/lib/src/a.ts Object.getOwnPropertyDescriptor(global, \"process\")",
      "4 ambient-global packages/lib/src/a.ts Reflect.has(self, \"Deno\")",
      "5 ambient-global packages/lib/src/a.ts process: runtime",
      "5 ambient-global packages/lib/src/a.ts \"Bun\": runtime"
    ])
  })

  it("follows a name given to the global object, through any chain", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "const late = () => h.process;",
      "const g = globalThis; g.process.env.X; const h = (g).self; h[\"Bun\"];",
      "const { Deno: runtime } = h; Reflect.get(g, \"process\"); read(h);",
      "function boot(root = global) { return root.Bun ?? root.fetch }",
      "function local(g) { return g.process }",
      "const own = { process: 1 }; own.process; const i = own; i.process;",
      "const a = b, b = a; a.process;",
      "const key = Symbol.for(\"registry\"); g[key] ??= 1;"
    ].join("\n")
    expect(findings(bundle, workspace).map((line) => line.replace("packages/lib/src/a.ts ", ""))).toEqual([
      "2 ambient-global h.process",
      "3 ambient-global g.process",
      "3 ambient-global h[\"Bun\"]",
      "4 ambient-global Deno: runtime",
      "4 ambient-global Reflect.get(g, \"process\")",
      "4 global-object read(h)",
      "5 ambient-global root.Bun"
    ])
  })

  it("reads a key a variable holds, unless the variable changes", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "var host = \"process\", own = \"__registry\", counted = \"a\", swapped = \"b\", looped = \"c\";",
      "globalThis[host]; Object.defineProperty(globalThis, own, {}); globalThis[own];",
      "counted += \"b\"; ({ x: swapped } = value); for (looped of values);",
      "globalThis[counted]; globalThis[swapped]; globalThis[looped];"
    ].join("\n")
    expect(findings(bundle, workspace).map((line) => line.replace("packages/lib/src/a.ts ", ""))).toEqual([
      "3 ambient-global globalThis[host]",
      "5 global-object globalThis[counted]",
      "5 global-object globalThis[swapped]",
      "5 global-object globalThis[looped]"
    ])
  })

  it("reports the global object used as a value, which puts every later read out of sight", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "((g) => g.process.env.X)(globalThis);",
      "let g; g = globalThis;",
      "globalThis[k()]; globalThis[name];",
      "const { [k]: a, crypto } = self;",
      "const { fetch, ...rest } = global;",
      "let b; ({ ...b } = globalThis); ({ window: b } = globalThis);",
      "read(1, globalThis); Reflect.get(globalThis, k); Reflect.ownKeys(globalThis); fetch.call(null, globalThis);",
      "const [first] = globalThis; carried = { globalThis }; harden([globalThis]);",
      "// node_modules/dep/index.js",
      "read(globalThis);"
    ].join("\n")
    expect(findings(bundle, workspace).map((line) => line.replace("global-object packages/lib/src/a.ts ", ""))).toEqual([
      "2 ((g) => g.process.env.X)(globalThis)",
      "3 g = globalThis",
      "4 globalThis[k()]",
      "4 globalThis[name]",
      "5 { [k]: a, crypto } = self",
      "6 { fetch, ...rest } = global",
      "7 { ...b } = globalThis",
      "7 { window: b } = globalThis",
      "8 read(1, globalThis)",
      "8 Reflect.get(globalThis, k)",
      "8 Reflect.ownKeys(globalThis)",
      "8 fetch.call(null, globalThis)",
      "9 [first] = globalThis",
      "9 globalThis",
      "9 [globalThis]"
    ])
  })

  it("passes a global object whose every read is named where it stands", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "globalThis.fetch; self.postMessage(1); window[\"document\"]; globalThis?.crypto; globalThis[0];",
      "const key = Symbol.for(\"@smthrs/registry\"); const own = Symbol(\"own\");",
      "globalThis[key] ??= new Map(); globalThis[Symbol.for(\"other\")]; globalThis[Symbol.toStringTag]; globalThis[own];",
      "typeof globalThis; typeof window !== \"undefined\"; value === globalThis; \"crypto\" in globalThis;",
      "fetch.bind(globalThis); fetch.call(globalThis, url); setTimeout[\"apply\"](self, []);",
      "Object.defineProperty(globalThis, \"registry\", {}); Reflect.get(globalThis, key);",
      "const { crypto, \"fetch\": request } = globalThis; let c; ({ crypto: c } = globalThis);",
      "function each(self, global) { return [self, global[self]] }",
      "const window2 = { self: 1, window: 2 }; window2.self; window2.global;",
      "class Child { self = 1; window() {} }"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([])
  })

  it("reports a key that only looks like a symbol", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "let key; const copy = name; const text = String(\"process\"); function named() {}",
      "globalThis[key]; globalThis[copy]; globalThis[text]; globalThis[named]; globalThis[free]; globalThis[box.Symbol.key]; globalThis[box.key()];"
    ].join("\n")
    expect(findings(bundle, workspace).map((line) => line.split(" ").at(-1))).toEqual([
      "globalThis[key]",
      "globalThis[copy]",
      "globalThis[text]",
      "globalThis[named]",
      "globalThis[free]",
      "globalThis[box.Symbol.key]",
      "globalThis[box.key()]"
    ])
  })

  it("reports host properties read through destructuring in governed modules", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "const { process, Bun: runtime } = globalThis; process.cwd(); runtime.version;",
      "function read({ 'Deno': deno } = globalThis) { return deno.cwd() }",
      "const { ['process']: child } = globalThis;",
      "// node_modules/dep/index.js",
      "const { Bun } = globalThis;"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "2 ambient-global packages/lib/src/a.ts process",
      "2 ambient-global packages/lib/src/a.ts Bun: runtime",
      "3 ambient-global packages/lib/src/a.ts 'Deno': deno",
      "4 ambient-global packages/lib/src/a.ts ['process']: child"
    ])
  })

  it("distinguishes destructured host properties from local bindings and unrelated keys", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "const { crypto: process } = globalThis;",
      "function read({ process: local }) { return local.pid }",
      "function shadow(globalThis) { const { Bun: local } = globalThis; return local.version }",
      "const { nested: { process: child } } = globalThis;"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([])
  })

  it("passes a governed module's own bindings and properties that share those names", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "const process = spawn(); process.stdout;",
      "function exit(Bun) { return Bun.gc }",
      "const { process: child } = handle; child.pid;",
      "const record = { process: 1, Bun: 2, \"Deno\": 3 };",
      "class Runner { process() {} Bun = 1 }",
      "handle.process.kill(); handle[\"Bun\"]; Reflect.get(handle, \"process\");",
      "{ const Deno = 1; ({ Deno }); }",
      "import(\"./chunk.js\");"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([])
  })

  it("reports node: and bun: module specifiers in a governed module only", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "const fs = load(\"node:fs\"), sqlite = load(`bun:sqlite`), other = load(\"nodes:x\"), word = \"node\";",
      "// node_modules/dep/index.js",
      "const hooks = \"node:async_hooks\";"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "2 host-module packages/lib/src/a.ts \"node:fs\"",
      "2 host-module packages/lib/src/a.ts `bun:sqlite`"
    ])
  })

  it("passes a host module name that is only compared, and still reports one that is loaded or kept", () => {
    const bundle = [
      "// packages/lib/src/a.ts",
      "if (name === \"node:module\" || \"bun:ffi\" != name) count++;",
      "if (name.startsWith(\"node:\") || name.startsWith(\"bun:\")) builtins.push(name);",
      "const id = name === \"node:fs\" ? \"node:fs\" : fallback;",
      "load(\"node:vm\"); names.push(\"node:os\"); startsWith(\"node:net\"); id || \"node:dns\";"
    ].join("\n")
    expect(findings(bundle, workspace)).toEqual([
      "4 host-module packages/lib/src/a.ts \"node:fs\"",
      "5 host-module packages/lib/src/a.ts \"node:vm\"",
      "5 host-module packages/lib/src/a.ts \"node:os\"",
      "5 host-module packages/lib/src/a.ts \"node:net\"",
      "5 host-module packages/lib/src/a.ts \"node:dns\""
    ])
  })

  it("cuts a long access to 80 characters", () => {
    const [access] = hiddenHostAccess(`import(${"x".repeat(100)})`, () => false)
    expect(access?.call).toHaveLength(80)
  })
})
