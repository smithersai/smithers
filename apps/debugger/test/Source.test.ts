import * as fs from "node:fs"
import { describe, expect, it } from "vitest"
import * as Source from "../src/core/Source.ts"

const release = fs.readFileSync(new URL("../examples/release.vibe", import.meta.url), "utf8")
const codes = (id: string, text: string) => Source.check(id, text).map((entry) => entry.code)
const minimal = (id: string, extra = "") =>
  `import { Flow } from "@smthrs/flow"\n${extra}\nexport default Flow.make("${id}", { payload: {}, success: Schema.String, body: () => x })\n`

describe("Source.check", () => {
  it("accepts the shipped examples", () => {
    expect(Source.check("release", release)).toEqual([])
    expect(Source.check("audit", fs.readFileSync(new URL("../examples/audit.vibe", import.meta.url), "utf8"))).toEqual([])
  })

  it("accepts the example the guide teaches", () => {
    const example = Source.guide.slice(Source.guide.indexOf("import { Action"))
    expect(Source.check("digest", example)).toEqual([])
  })

  it("refuses ids that are malformed or name a system command", () => {
    expect(codes("Bad Id", minimal("Bad Id"))).toEqual(["invalid_id"])
    for (const id of Source.reservedIds) expect(codes(id, minimal(id))).toEqual(["reserved_id"])
  })

  it("refuses imports outside the allowlist, including subpaths, re-exports and bare imports", () => {
    expect(codes("a", minimal("a", `import * as fs from "node:fs"`))).toEqual(["import_refused"])
    expect(codes("a", minimal("a", `import { x } from "@smthrs/platform-node"`))).toEqual(["import_refused"])
    expect(codes("a", minimal("a", `export * from "../other/flow.vibe"`))).toEqual(["import_refused"])
    expect(codes("a", minimal("a", `import "node:child_process"`))).toEqual(["import_refused"])
    expect(codes("a", minimal("a", `import * as S from "effect/Schema"`))).toEqual([])
  })

  it("refuses the names that reach outside a script, and reports where", () => {
    const found = Source.check("a", minimal("a", "const p = process.env.HOME"))
    expect(found).toEqual([{ line: 2, column: 11, code: "forbidden", message: "A script may not use process" }])
    for (const text of ["await import('x')", "require('x')", "eval('1')", "new Function('1')", "globalThis.x", "(() => 1).constructor", "import.meta.url"]) {
      expect(codes("a", minimal("a", `const v = ${text}`))).toContain("forbidden")
    }
  })

  it("matches forbidden forms in the raw text, so nothing can hide them", () => {
    // A regex literal holding a quote once hid the rest of its line from the check.
    expect(codes("a", minimal("a", `// @ts-ignore\nconst r = /'/; const p = globalThis.process.env`))).toEqual(["forbidden", "forbidden", "forbidden"])
    expect(codes("a", minimal("a", "const g = global\\u0054his"))).toEqual(["forbidden"])
    expect(codes("a", minimal("a", "const p: any = 1"))).toEqual(["forbidden"])
    expect(codes("a", minimal("a", "const p = (1 as any).x"))).toEqual(["forbidden"])
    expect(codes("a", minimal("a", `const v = "require('x')"`))).toEqual(["forbidden"])
    // Plain words stay usable: only the forms that reach the process are refused.
    expect(codes("a", minimal("a", `// process each order\nconst note = "the process is slow"`))).toEqual([])
  })

  it("reads through a comment inside a forbidden form", () => {
    for (const text of ["await import/**/(n)", "require /* x */ ('x')", "process/* x */.env", "console // x\n  .log(1)", "import/**/.meta.url", "(1 as/**/any).x"]) {
      expect(codes("a", minimal("a", `const v = ${text}`))).toEqual(["forbidden"])
    }
  })

  it("refuses any wherever a type can be, and leaves the word alone in text and names", () => {
    for (const text of ["const p = [] as Array<any>", "type P = any", "const f = (x: string | any) => x", "const p = <any>x", "const p: any[] = []", "type M = Map<string, any>"]) {
      expect(codes("a", minimal("a", text))).toEqual(["forbidden"])
    }
    expect(codes("a", minimal("a", `// use any target, or any other\nconst note = "first, any target"\nconst one = list.any(1)\nconst two = { any: 1 }`))).toEqual([])
  })

  it("refuses an import alias, a detached make and a side-effect import", () => {
    expect(Source.check("a", `import { Flow as F } from "@smthrs/flow"\nexport default F.make("a", {})`).map((entry) => entry.code)).toContain("alias_refused")
    expect(codes("a", minimal("a", `const m = Flow.make\nm("zzz", {})`))).toEqual(["tag_refused"])
    expect(codes("a", minimal("a", `import "effect"\nconst F = Flow`))).toEqual(["alias_refused"])
  })

  it("holds every tag inside the script's id", () => {
    expect(codes("a", minimal("b"))).toEqual(["tag_refused", "tag_refused"])
    expect(codes("a", minimal("a", `const S = Action.make("script/save", {})`))).toEqual(["tag_refused"])
    expect(codes("a", minimal("a", `const S = Action.make("ab/x", {})`))).toEqual(["tag_refused"])
    expect(codes("a", minimal("a", `const S = Action.make("a/x", {})\nconst T = Action.make("a/x", {})`))).toEqual(["duplicate_tag"])
    expect(codes("a", `const F = Flow.make("a", {})`)).toEqual(["no_default_flow"])
  })

  it("reads an import clause that spans lines or follows another statement", () => {
    expect(codes("a", minimal("a", `import {\n  readFileSync\n} from "node:fs"`))).toEqual(["import_refused"])
    expect(codes("a", minimal("a", `const one = 1; import * as cp from "node:child_process"`))).toEqual(["import_refused"])
  })

  it("refuses a renamed Flow or Action, an unbound declaration and a tag that is not a literal", () => {
    expect(codes("a", minimal("a", `const F = Flow\nexport const Other = F.make("other", {})`))).toContain("alias_refused")
    expect(codes("a", minimal("a", `Flow.make("zzz", {})`))).toEqual(["tag_refused"])
    expect(codes("a", minimal("a", `const tag = "a/x"\nconst S = Action.make(tag, {})`))).toEqual(["tag_refused"])
  })

  it("refuses a quoted key that reaches a constructor, and console", () => {
    expect(codes("a", minimal("a", `const k = (() => 1)["constructor"]`))).toEqual(["forbidden"])
    expect(codes("a", minimal("a", "console.log(1)"))).toEqual(["forbidden"])
  })

  it("leaves a template's text alone and reads its expressions, nested ones included", () => {
    expect(codes("a", minimal("a", "const note = `the process is slow`"))).toEqual([])
    expect(codes("a", minimal("a", "const note = `${process.pid}`"))).toEqual(["forbidden"])
    expect(codes("a", minimal("a", "const v = `x${ { b: `y${1}` }.b } process`"))).toEqual([])
    expect(codes("a", minimal("a", "const v = `x${ { b: `y${globalThis}` }.b }`"))).toEqual(["forbidden"])
  })

  it("refuses a script over 64 KB", () => {
    expect(codes("a", minimal("a", `// ${"x".repeat(Source.maxSourceBytes)}`))).toEqual(["too_large"])
  })
})

describe("Source.guide", () => {
  it("teaches the form of --wait the command line takes", () => {
    // Incur reads a boolean payload field with its value; `--wait` alone is "Missing value for flag".
    expect(Source.guide.match(/--wait\b(?! true)/g)).toBeNull()
    expect(Source.guide).toContain("--wait true")
  })
})

describe("Source.outline", () => {
  const outline = Source.outline(release)

  it("finds each declaration, its range and its handler", () => {
    expect(outline.description).toBe("Build a target in a child flow, then publish it in another.")
    expect(outline.declarations.map(({ endLine, handlerLine, ident, kind, line, tag }) => [kind, tag, ident, line, endLine, handlerLine])).toEqual([
      ["action", "release/compile", "Compile", 7, 10, 54],
      ["action", "release/test", "Test", 12, 17, 58],
      ["action", "release/upload", "Upload", 19, 22, 65],
      ["flow", "release/build", "Build", 24, 33, null],
      ["flow", "release/publish", "Publish", 35, 39, null],
      ["flow", "release", "default", 41, 51, null]
    ])
  })

  it("places every call in the flow whose body holds it", () => {
    expect(outline.calls.map(({ line, method, tag, within }) => [within, method, tag, line])).toEqual([
      ["release/build", "call", "release/compile", 30],
      ["release/build", "call", "release/test", 31],
      ["release/publish", "call", "release/upload", 38],
      ["release", "child", "release/build", 48],
      ["release", "child", "release/publish", 49]
    ])
  })
})
