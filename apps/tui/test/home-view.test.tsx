import { testRender } from "@opentui/react/test-utils"
import { afterEach, expect, test } from "bun:test"
import { act } from "react"
import * as View from "../src/view.tsx"

const example = "Try: Where do I edit the startup code, and which test covers it?"

let setup: Awaited<ReturnType<typeof testRender>> | undefined
afterEach(async () => {
  await act(async () => {
    setup?.renderer.destroy()
    setup = undefined
  })
})

const draw = async (
  size: { readonly width: number; readonly height: number },
  props: Omit<Parameters<typeof View.Home>[0], "width">
) => {
  setup = await testRender(<View.Home width={size.width} {...props} />, size)
  await setup.renderOnce()
  return setup.captureCharFrame()
}

for (const width of [80, 64]) {
  test(`with no flows, the example prompt shows whole under the hints at ${width} columns`, async () => {
    const lines = (await draw({ width, height: 24 }, { flows: [], rows: 9 })).split("\n").map((line) => line.trim())
    const hints = lines.indexOf("/ commands  @ files  ! shell  ? keys")
    expect(hints).toBeGreaterThan(lines.indexOf("smithers"))
    expect(lines.indexOf(example)).toBeGreaterThan(hints)
  })
}

for (
  const [name, size, rows] of [
    ["one column too narrow", { width: 63, height: 24 }, 9],
    ["narrow", { width: 40, height: 24 }, 9],
    ["short", { width: 80, height: 4 }, 0]
  ] as const
) {
  test(`a ${name} terminal drops the example and keeps the logo and hints`, async () => {
    const frame = await draw(size, { flows: [], rows })
    expect(frame).not.toContain("Try:")
    expect(frame).toContain("smithers")
    expect(frame).toContain("/ commands  @ files")
    expect(frame).toContain("? keys")
  })
}

test("declared flows replace the example, even when none of them fits", async () => {
  const flows = [{ name: "review", keys: ["alt+z"] }]
  const listed = await draw({ width: 80, height: 24 }, { flows, rows: 9 })
  expect(listed).toMatch(/review\s+alt\+z/)
  expect(listed).not.toContain("Try:")
  await act(async () => setup?.renderer.destroy())
  expect(await draw({ width: 80, height: 24 }, { flows, rows: 0 })).not.toContain("Try:")
})
