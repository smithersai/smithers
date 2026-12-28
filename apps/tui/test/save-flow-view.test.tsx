import { testRender } from "@opentui/react/test-utils"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { act } from "react"
import type { Mode } from "../src/approval-mode.ts"
import { SaveFlowView } from "../src/save-flow-view.tsx"
import type { Step } from "../src/save-flow.ts"

const read = ["fs:read:**"]
const edit = ["fs:read:**", "fs:write:**"]
const command = "jj git init --colocate"

let root = ""
let setup: Awaited<ReturnType<typeof testRender>> | undefined

const proposal = (capabilities: ReadonlyArray<string>): Extract<Step, { readonly at: "draft" }>["proposal"] => ({
  status: "proposed",
  conversation: "conversation",
  instructions: [1],
  flow: "cart-notes",
  vary: "src/cart.ts",
  example: "src/price.ts",
  changed: "Summarize src/price.ts",
  capabilities,
  files: [{ path: ".smithers/flows/cart-notes/flow.mdx", contents: "Summarize [args]" }],
  digest: "digest",
  check: { flow: "cart-notes", executionDigest: "digest", passed: true, cases: [], tested: "", notTested: "" }
})
const draft = (capabilities: ReadonlyArray<string>): Step => ({
  at: "draft",
  proposal: proposal(capabilities),
  armedAt: 0
})

const show = async (
  step: Step,
  options: { readonly cwd?: string; readonly approvals?: Mode; readonly height?: number } = {}
) => {
  await act(async () => {
    setup = await testRender(
      <box style={{ width: "100%", height: "100%" }}>
        <SaveFlowView
          step={step}
          cwd={options.cwd ?? root}
          approvals={options.approvals}
          nameable
          scrollRef={{ current: undefined }}
        />
      </box>,
      { width: 80, height: options.height ?? 40 }
    )
  })
  await setup!.renderOnce()
  await setup!.renderOnce()
  // The screen's words, whatever the wrapping.
  return setup!.captureCharFrame().replace(/\s+/g, " ")
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tui-save-flow-view-")))
})
afterEach(async () => {
  await act(async () => {
    setup?.renderer.destroy()
    setup = undefined
  })
  rmSync(root, { recursive: true, force: true })
})

test.each<{ readonly mode: Mode; readonly says: string }>([
  { mode: "ask", says: "Approval mode ask requests this access once for the whole run." },
  { mode: "all", says: "Approval mode all lets the flow act without asking." },
  { mode: "deny", says: "Approval mode deny blocks this run." }
])("an editing draft says what approval mode $mode does before it is saved", async ({ mode, says }) => {
  const words = await show(draft(edit), { approvals: mode })
  expect(words).toContain("not saved yet")
  expect(words).toContain(`fs:read:**, fs:write:** ${says}`)
})

test.each<Mode>(["ask", "all", "deny"])("a reading flow starts without asking under %s", async (mode) => {
  const words = await show(draft(read), { approvals: mode })
  expect(words).toContain(`Read-only runs start without asking in approval mode ${mode}.`)
})

test("one input shows its example; several show each name with its default, before and after the save", async () => {
  expect(await show(draft(read))).toContain("The task when the input is \"src/price.ts\" Summarize src/price.ts")
  expect(setup!.captureCharFrame()).not.toContain("Inputs")
  const several = {
    ...proposal(read),
    inputs: [
      { name: "file", default: "src/cart.ts", example: "src/price.ts" },
      { name: "check", default: "npm test", example: "npm run check" }
    ]
  }
  const inputs = "Inputs, and the text each has when left alone file: \"src/cart.ts\" check: \"npm test\""
  await act(async () => setup!.renderer.destroy())
  const before = await show({ at: "draft", proposal: several, armedAt: 0 })
  expect(before).toContain(inputs)
  expect(before).toContain("The task when file is \"src/price.ts\" and check is \"npm run check\"")
  await act(async () => setup!.renderer.destroy())
  expect(await show({ at: "saved", proposal: several })).toContain(inputs)
})

test("a host with no approval mode shows the access alone", async () => {
  const words = await show(draft(edit))
  expect(words).toContain("Access for each run fs:read:**, fs:write:**")
  expect(words).not.toContain("Approval mode")
})

test("an editing flow outside jj says how to opt in, before the save and before a run", async () => {
  expect(await show(draft(edit))).toContain(command)
  await act(async () => setup!.renderer.destroy())
  expect(await show({ at: "saved", proposal: proposal(edit) })).toContain(command)
})

test("a Git checkout without jj still gets the heads-up", async () => {
  mkdirSync(join(root, ".git"))
  expect(await show(draft(edit))).toContain(command)
})

test("a folder below a jj workspace gets no heads-up, even inside a nested Git checkout", async () => {
  const cwd = join(root, "nested", "src")
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(root, ".jj"))
  mkdirSync(join(root, "nested", ".git"))
  expect(await show(draft(edit), { cwd })).not.toContain(command)
})

test("a reading flow outside jj gets no heads-up", async () => {
  expect(await show(draft(read))).not.toContain(command)
})

test("the hints scroll in a short terminal, so the flow's name and a failure stay visible", async () => {
  const words = await show(
    { at: "saved", proposal: proposal(edit), note: { text: "The save failed", failed: true } },
    { approvals: "ask", height: 8 }
  )
  expect(words).toContain("cart-notes")
  expect(words).toContain("The save failed")
})
