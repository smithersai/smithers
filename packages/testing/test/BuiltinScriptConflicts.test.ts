import { describe, expect, it } from "vitest"
import * as BuiltinScript from "../src/BuiltinScript.ts"

const conflict = (file: string) => [{ role: "user", content: `${BuiltinScript.teachings.conflict} "${file}"` }]

const planned = (directives: BuiltinScript.Directives) => {
  const script = BuiltinScript.make()
  const task = JSON.stringify({ input: { prompt: BuiltinScript.tag(directives) } })
  const teaching = BuiltinScript.teachings["coding/draft-plan"]
  script.respond([{ role: "system", content: `${teaching}\nThe task for this run:\n${task}` }])
  return (file: string) => script.respond(conflict(file))?.name
}

const flow = ".smithers/flows/todo/flow.ts"

describe("a noResolve TODO's conflicts", () => {
  it("gives up on the flow a flowEdit TODO writes, not on JOURNEY.md", () => {
    const name = planned({ flowEdit: true, noResolve: true })
    expect(name(flow)).toBe("conflict/noresolve")
    expect(name("JOURNEY.md")).toBe("conflict/resolve")
  })

  it("gives up on every file a changelog TODO writes", () => {
    const name = planned({ changelog: true, noResolve: true })
    expect(name("JOURNEY.md")).toBe("conflict/noresolve")
    expect(name("CHANGELOG.md")).toBe("conflict/noresolve")
  })
})

describe("the conflict resolution cell", () => {
  it("keeps marker-like lines outside the conflict", async () => {
    const content = [
      "Title",
      "=======",
      "<<<<<<< conflict 1 of 1",
      "%%%%%%% diff from base to side 1",
      " shared",
      "-old",
      "+left",
      "+++++++ side 2",
      "right",
      ">>>>>>> conflict 1 of 1 ends",
      "after",
      "----------",
      ""
    ].join("\n")
    const text = String(BuiltinScript.make().respond(conflict("notes.md"))?.text)
    const source = text.slice("```cell\n".length, -"\n```".length)
    let written: unknown
    const ctx = {
      call: async (tool: string, input: { readonly content?: string }) => {
        if (tool === "write") written = input.content
        return { ok: true, content }
      },
      done: () => {}
    }
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
    await new AsyncFunction("ctx", source)(ctx)
    expect(written).toBe(["Title", "=======", "shared", "left", "right", "after", "----------", ""].join("\n"))
  })
})
