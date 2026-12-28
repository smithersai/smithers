import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { test } from "node:test"
import { paperTokens } from "../src/design/tokens.ts"

test("standalone viewers, app icons and theme inputs match the Factory source", () => {
  execFileSync(process.execPath, ["sync-identity.mjs", "--check"], { cwd: import.meta.dirname })
})

function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const x = parseInt(pair, 16) / 255
    return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4
  })
  return .2126 * r + .7152 * g + .0722 * b
}

for (const scheme of ["light", "dark"]) {
  test(scheme + " controls, secondary text and feedback remain readable", () => {
    const colors = paperTokens[scheme]
    function check(foreground, background, minimum = 4.5) {
      const a = luminance(colors[foreground]), b = luminance(colors[background])
      const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
      assert.ok(ratio >= minimum, foreground + " on " + background + " has contrast " + ratio)
    }
    for (const surface of ["paper", "surface", "wash"]) {
      for (const text of ["ink", "muted", "brand", "warning", "success", "danger"]) check(text, surface)
      check("focus", surface, 3)
    }
    check("onSignal", "signal")
    check("onBrand", "brand")
  })
}
