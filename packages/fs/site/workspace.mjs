import { mount } from "./browser.mjs"

// Only the MCP client signs in. The browser workspace is always local.
export function start() {
  mount(document.querySelector("#workspace"))
}
