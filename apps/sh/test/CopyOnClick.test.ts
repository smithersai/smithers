// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { copyOnClick } from "../src/ui/copyOnClick.ts"

/** The clipboard is the browser's boundary, so each case decides how the browser answers. */
const clipboard = (writeText: ((text: string) => Promise<void>) | undefined) =>
  vi.stubGlobal("navigator", writeText === undefined ? {} : { clipboard: { writeText } })

const mount = () => {
  const button = document.createElement("button")
  const log: Array<string> = []
  const stop = copyOnClick(button, "smthrs tui",
    copied => log.push(copied ? "copied" : "refused"), () => log.push("restored"))
  return { button, log, stop }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("copies the exact text, then restores the button", async () => {
  const written: Array<string> = []
  clipboard(async text => { written.push(text) })
  const { button, log } = mount()
  button.click()
  await vi.advanceTimersByTimeAsync(2499)
  expect(written).toEqual(["smthrs tui"])
  expect(log).toEqual(["copied"])
  await vi.advanceTimersByTimeAsync(1)
  expect(log).toEqual(["copied", "restored"])
})

it.each([
  ["denies permission", () => Promise.reject(new DOMException("Denied", "NotAllowedError"))],
  ["has no clipboard", undefined],
])("reports a refusal when the browser %s", async (_, writeText) => {
  clipboard(writeText)
  const { button, log } = mount()
  button.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(log).toEqual(["refused"])
})

it("shows only the latest click when an earlier copy settles late", async () => {
  const settle: Array<() => void> = []
  clipboard(() => new Promise(resolve => settle.push(resolve)))
  const { button, log } = mount()
  button.click()
  button.click()
  settle[1]!()
  await vi.advanceTimersByTimeAsync(0)
  settle[0]!()
  await vi.advanceTimersByTimeAsync(2500)
  expect(log).toEqual(["copied", "restored"])
})

it("goes quiet after cleanup, even with a copy in flight", async () => {
  let settle = () => {}
  let calls = 0
  clipboard(() => new Promise(resolve => { calls++; settle = resolve }))
  const { button, log, stop } = mount()
  button.click()
  stop()
  settle()
  button.click()
  await vi.advanceTimersByTimeAsync(2500)
  expect(calls).toBe(1)
  expect(log).toEqual([])
})
