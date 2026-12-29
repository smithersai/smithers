import { testRender } from "@opentui/react/test-utils"
import { afterEach, expect, it } from "bun:test"
import { act } from "react"
import stringWidth from "string-width"
import * as View from "../src/view.tsx"

let setup: Awaited<ReturnType<typeof testRender>> | undefined
afterEach(async () => {
  await act(async () => {
    setup?.renderer.destroy()
    setup = undefined
  })
})

const list = async (rows: ReadonlyArray<View.Row>, width: number) => {
  setup = await testRender(
    <View.List rows={rows} selected={0} height={rows.length} background="#011627" empty="Empty" width={width} />,
    { width, height: rows.length + 1 }
  )
  await setup.renderOnce()
  return setup.captureCharFrame().split("\n")
}

it("one long hint leaves the other descriptions whole, and its own ends in an ellipsis", async () => {
  const lines = await list([
    { key: "new", label: "/new", detail: "Start a new conversation" },
    { key: "grep", label: "/grep", hint: "[text]", detail: "Show only rows containing text" },
    { key: "flow", label: "/flow", hint: "<name> [json|key=value|prompt]", detail: "Run a flow or agent by name" }
  ], 60)
  expect(lines[0]).toContain("Start a new conversation")
  expect(lines[1]).toContain("Show only rows containing text")
  expect(lines[0]!.indexOf("Start")).toBe(lines[1]!.indexOf("Show"))
  expect(lines[2]).toMatch(/<name> \[json\|key=value\|prompt\] {2}Run a flow.*…/)
  expect(stringWidth(lines[2]!.trimEnd())).toBeLessThanOrEqual(59)
})

it("a label uses the room a short detail leaves, and an aside keeps its place", async () => {
  const label = "Explain why the nightly build fails on Linux only"
  const lines = await list([
    { key: "long", label, detail: "2m ago" },
    { key: "aside", label: "Short", detail: "x".repeat(80), aside: { mark: "✓", tone: "#ffffff", text: "1h ago" } }
  ], 90)
  expect(lines[1]).toMatch(/x+… {2}✓ 1h ago/)
  await act(async () => setup?.renderer.destroy())
  expect((await list([{ key: "long", label, detail: "2m ago" }], 68))[0]).toContain(`${label}  2m ago`)
})

it("keeps long and Unicode picker labels separate from aligned metadata", async () => {
  setup = await testRender(
    <View.List
      rows={[
        { key: "long", label: "This session has a very long prompt that needs a visible date", detail: "today" },
        { key: "unicode", label: "中文 🦉 café", detail: "today" },
        { key: "short", label: "Short", detail: "today" },
        { key: "emoji", label: "👩🏽‍💻".repeat(30), detail: "today" },
        { key: "combining", label: "e\u0301".repeat(50), detail: "today" }
      ]}
      selected={0}
      height={5}
      background="#011627"
      empty="Empty"
    />,
    { width: 72, height: 7 }
  )
  await setup.renderOnce()
  const lines = setup.captureCharFrame().split("\n").filter((line) => line.includes("today"))
  expect(lines).toHaveLength(5)
  expect(lines[0]).toMatch(/… {2,}today/)
  expect(lines[1]).toContain("中文 🦉 café")
  expect(lines[3]).toMatch(/(?:👩🏽‍💻)+… {2,}today/)
  expect(lines[4]).toMatch(/(?:e\u0301)+… {2,}today/)
  const starts = lines.map((line) => stringWidth(line.slice(0, line.indexOf("today"))))
  expect(new Set(starts).size).toBe(1)
})
