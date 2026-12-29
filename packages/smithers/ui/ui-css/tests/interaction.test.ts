import { expect, test } from "bun:test"
import { smithersUiCss, tokens } from "../src/index.ts"

const css = smithersUiCss()

function rule(selector: string) {
  const body = css.split(`\n.sui-${selector} {`)[1]?.split("}")[0]
  if (!body) throw new Error(`Missing rule for ${selector}`)
  return body
}

test.each([
  "reasoning-trigger",
  "cot-trigger",
  "toolcall-trigger",
  "collapsible-header",
  "sandbox-trigger",
  "schema-trigger",
  "stack-trigger",
  "tests-suite-trigger",
  "profile-tab",
  "segmented-item",
  "command-palette-input"
])("%s draws keyboard focus inside its clipping container", (name) => {
  const focus = rule(`${name}:focus-visible`)
  expect(focus).toContain(`outline:2px solid ${tokens.ringBorder};`)
  expect(focus).toContain("outline-offset:-2px;")
})

test.each([
  "cot-step-trigger",
  "codeblock-tab",
  "flow-form-check",
  "profile-detail-link",
  "profile-org-link",
  "profile-repo-name",
  "sandbox-action",
  "webpreview-toolbar-button"
])("%s retains an outline when forced colors remove shadows", (name) => {
  expect(rule(`${name}:focus-visible`)).toContain(`outline:2px solid ${tokens.ringBorder};`)
})

test.each([
  "chat-messages",
  "chat-composer",
  "chat-composer-input",
  "dialog-content",
  "command-palette-input",
  "toolcall-trigger, .sui-toolcall-header"
])("%s includes padding in its width without the theme", (name) => {
  expect(rule(name)).toContain("box-sizing:border-box;")
})

test("repository home button defaults yield to disclosure focus styles", () => {
  expect(css).not.toContain(".sui-repository-home button:focus-visible")
  expect(css).toContain(":where(.sui-repository-home) button:focus-visible")
})

test("the docked composer fits between its fixed insets", () => {
  const docked = rule("chat-composer[data-docked='true']")
  expect(docked).toContain("width:auto;")
  expect(docked).toContain("max-width:720px;")
})

test("pressed link buttons override the base fill at the same specificity", () => {
  const pressed = ":active:not(:disabled):where(:not([aria-disabled='true']))"
  expect(rule("button-link" + pressed)).toContain("background:transparent;")
  expect(css.indexOf(".sui-button-link" + pressed)).toBeGreaterThan(css.indexOf(".sui-button" + pressed))
})

test.each(["input", "textarea", "select-trigger", "approval-note-input"])(
  "%s has a distinct field edge and a keyboard outline independent of its shadow",
  (name) => {
    expect(rule(name)).toContain(`border:1px solid ${tokens.textFaint};`)
    const focus = rule(`${name}:focus-visible`)
    expect(focus).toContain(`outline:2px solid ${tokens.ringBorder};`)
    expect(focus).toContain("outline-offset:2px;")
    expect(focus).toContain(`box-shadow:0 0 0 3px ${tokens.ring};`)
  }
)
