import singlefile from "@jitl/quickjs-singlefile-browser-release-sync"
import { QuickJSVariant } from "@smthrs/harness"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import { describe, expect, it } from "vitest"
import * as Docs from "../src/Docs.ts"
import * as Home from "../src/Home.ts"
import type * as Interactions from "../src/Interactions.ts"
import * as PresentationRealm from "../src/PresentationRealm.ts"
import * as ViewCode from "../src/ViewCode.ts"

const indexUrl = "https://docs.example.com/llms.txt"
const pathsOf = (text: string) => Docs.parse(text, indexUrl).pages.map((page) => page.path)

describe("Docs.parse", () => {
  it("reads one-line triple-backtick code as inline code, not a fence", () => {
    expect(pathsOf("# X\n\n```npm i x```\n\n- [A](/a.md)")).toEqual(["/a.md"])
  })

  it("still skips links inside a fenced block", () => {
    expect(pathsOf("```md title\n- [Hidden](/hidden.md)\n```\n- [A](/a.md)")).toEqual(["/a.md"])
  })

  it("keeps balanced parentheses in a link's destination", () => {
    const index = Docs.parse("- [Map](/api/map_(array).md)\n- [Set](/api/set_(hash).md): A set", indexUrl)
    expect(index.pages.map((page) => page.path)).toEqual(["/api/map_(array).md", "/api/set_(hash).md"])
    expect(index.pages[1]?.description).toBe("A set")
  })
})

describe("Home docs URL", () => {
  const read = (docs: string) => Home.read(JSON.stringify({ blocks: [], docs }))

  it("accepts @ after the authority", () => {
    const docs = "https://cdn.jsdelivr.net/npm/@scope/pkg/llms.txt"
    expect(read(docs)).toMatchObject({ _tag: "Declared", docs })
  })

  it.each(["https://user:pw@host.example/llms.txt", "https://user@host.example/llms.txt"])("refuses %s", (docs) => {
    expect(read(docs)).toEqual({ _tag: "Invalid", reason: "shape" })
  })
})

describe("ViewCode declaration labels", () => {
  const check = (code: string) =>
    ViewCode.check(`${code}\nexport default function View() { return <p>Hi</p> }`, { components: [] })

  it.each([
    "enum Side { top, bottom }",
    "class A { #top = 1; read() { return this.#top } }"
  ])("accepts %s", async (code) => {
    const checked = await Effect.runPromise(check(code))
    expect(checked.source).toContain(code)
  })

  it.each(["const x = top", "enum Side { left = top }"])("still refuses the global in %s", async (code) => {
    const error = await Effect.runPromise(Effect.flip(check(code)))
    expect(error.reason).toBe("refused")
    expect(Redacted.value(error.detail)).toContain("top is refused in a view")
  })
})

describe("PresentationRealm.interact", () => {
  const bundle = `globalThis.__smithersPresentation = {
    render: function (factory, props, state) { return "<p>" + state + "</p>" },
    reduce: function (factory, state, event) { return state },
    components: []
  }`
  const module = new ViewCode.CheckedModule({
    source: "",
    compiled: "",
    digest: "0".repeat(64),
    interactions: {},
    reduces: true
  })

  it.each([
    ["a BigInt argument", { name: "add", arg: 1n }],
    ["no event", undefined]
  ])("fails typed on %s, then renders", async (_label, event) => {
    const program = Effect.gen(function*() {
      const realm = yield* PresentationRealm.make({ bundle })
      const error = yield* Effect.flip(
        realm.interact({ module, props: {}, state: 0, event: event as unknown as Interactions.Event })
      )
      const html = yield* realm.render({ module, props: {}, state: 0 })
      return { reason: error.reason, html }
    })
    const result = await Effect.runPromise(
      program.pipe(Effect.scoped, Effect.provide(QuickJSVariant.layerVariant(singlefile)))
    )
    expect(result).toEqual({ reason: "invalid_input", html: "<p>0</p>" })
  })
})
