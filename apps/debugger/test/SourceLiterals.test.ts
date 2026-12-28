import { assert, describe, it } from "vitest"
import * as Source from "../src/core/Source.ts"

const script = (handler: string, description: string): string =>
  [
    "import { Action, Flow } from \"@smthrs/flow\"",
    "const Clean = Action.make(\"demo/clean\", { payload: { text: Schema.String }, success: Schema.String })",
    `export const layer = Clean.toLayer(effect ({ text }) => ${handler})`,
    `export default Flow.make("demo", { description: ${description}, body: ({ text }) => Clean.call({ text }) })`
  ].join("\n")

describe("literals", () => {
  it("reads past a quote or bracket inside a regex literal", () => {
    for (const handler of ["text.replace(/`/g, \"\")", "text.replace(/[/'(]/g, \"\")", "text.split(/\\//).join(\"`\")"]) {
      const source = script(handler, "\"Clean text\"")
      assert.deepStrictEqual(Source.check("demo", source), [], handler)
      assert.strictEqual(Source.outline(source).calls[0]?.line, 4)
    }
  })

  it("keeps reading code between two divisions", () => {
    const { declarations } = Source.outline("const n = total / Flow.make(\"demo/x\") / 2")
    assert.deepStrictEqual(declarations.map((entry) => entry.tag), ["demo/x"])
  })

  it("keeps a description that holds another kind of quote", () => {
    const description = (literal: string) => Source.outline(script("text", literal)).description
    assert.strictEqual(description("\"Don't retry\""), "Don't retry")
    assert.strictEqual(description("'Don\\'t retry'"), "Don't retry")
    assert.strictEqual(description("\"Plain\""), "Plain")
  })
})
