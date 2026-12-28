import type * as Promote from "@smthrs/cli/commands/ConversationPromote"
import { describe, expect, test } from "bun:test"
import * as SaveFlow from "../src/save-flow.ts"

const conversation: Promote.Conversation = {
  status: "listed",
  id: "conversation-1",
  instructions: [{ number: 1, text: "Summarize\n  src/cart.ts" }, { number: 3, text: "Now add a test" }],
  excluded: [{ number: 2, reason: "redacted" }, { number: 4, reason: "not_finished" }]
}
const labels = (open: SaveFlow.Checklist) => SaveFlow.rows(open).map(({ label }) => label)

describe("the steps checklist", () => {
  test("lists every step in order, the newest one that can be kept checked and selected", () => {
    const open = SaveFlow.checklist(conversation)!
    expect(labels(open)).toEqual([
      "[ ] Summarize src/cart.ts",
      "    Step 2: held a credential",
      "[x] Now add a test",
      "    Step 4: did not finish"
    ])
    expect(open.selected).toBe(2)
  })

  test("space checks and unchecks a step, and never one that cannot be kept", () => {
    const open = SaveFlow.checklist(conversation)!
    const first = SaveFlow.toggle({ ...open, selected: 0 })
    expect([...first.checked].sort()).toEqual([1, 3])
    expect([...SaveFlow.toggle(first).checked]).toEqual([3])
    const withheld = { ...open, selected: 1 }
    expect(SaveFlow.toggle(withheld)).toBe(withheld)
    // The checklist it came from is unchanged.
    expect([...open.checked]).toEqual([3])
  })

  test("labels a step that may not be the person's and leaves it for them to check", () => {
    const [one, three] = conversation.instructions
    const mixed = SaveFlow.checklist({ ...conversation, instructions: [one!, { ...three!, unverified: true }] })!
    expect(labels(mixed)).toEqual([
      "[x] Summarize src/cart.ts",
      "    Step 2: held a credential",
      "[ ] May not be yours: Now add a test",
      "    Step 4: did not finish"
    ])
    expect(mixed.selected).toBe(0)
    expect([...SaveFlow.toggle({ ...mixed, selected: 2 }).checked].sort()).toEqual([1, 3])
  })

  test("opens with nothing checked when no step is known to be the person's", () => {
    const old = SaveFlow.checklist({
      ...conversation,
      instructions: conversation.instructions.map((each) => ({ ...each, unverified: true as const }))
    })!
    expect(old.checked.size).toBe(0)
    expect(old.selected).toBe(2)
    expect([...SaveFlow.toggle(old).checked]).toEqual([3])
  })

  test("does not open with no step to keep", () => {
    expect(SaveFlow.checklist({ ...conversation, instructions: [] })).toBeUndefined()
  })
})

describe("the run form", () => {
  test("asks for one new text when the flow takes one", () => {
    const { draft, fields } = SaveFlow.runFormOf(undefined)
    expect(fields).toMatchObject([{ name: "args", label: "New input", required: true }])
    expect(draft).toEqual({})
  })

  test("shows every named input with its default, and none is required", () => {
    const { draft, fields } = SaveFlow.runFormOf([
      { name: "file", default: "src/math.js", example: "src/tax.js" },
      { name: "check", default: "npm test", example: "npm run check" }
    ])
    expect(fields.map(({ kind, label, name, required }) => [name, label, kind, required])).toEqual([
      ["file", "file", "text", false],
      ["check", "check", "text", false]
    ])
    expect(draft).toEqual({ file: "src/math.js", check: "npm test" })
  })
})

test.each<[ReadonlyArray<string>, string]>([
  [["Rename `total` in src/cart.ts"], "total"],
  [["Fix it", "Summarize src/cart.ts."], "src/cart.ts"],
  [["Read README.md, then stop"], "README.md"],
  [["Close #42 today"], "#42"],
  [["Tidy up"], ""]
])("guesses the text that changes in %j", (texts, expected) => {
  expect(SaveFlow.suggest(texts)).toBe(expected)
})
