import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { paperTokens } from "../src/design/tokens.ts"

test("standalone viewers, app icons and theme inputs match the Factory source", () => {
  execFileSync(process.execPath, ["sync-identity.mjs", "--check"], { cwd: import.meta.dirname })
})

test("Double Take exports preserve both drawings and the two theme palettes", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8")
  const paths = svg => Array.from(svg.matchAll(/<path [^>]*? d=["']([^"']+)["']/g), match => match[1])
  const primary = read("../../../../apps/mvp/scripts/factory/web/mark.svg")
  const secondary = read("logos/secondary/icon.svg")
  const [full, tab] = paths(primary)
  const [,, accent] = paths(secondary)
  assert.ok(full && tab && accent)
  assert.deepEqual(paths(secondary), [full, tab, accent])
  for (const theme of ["light", "dark"]) {
    const { ink, signal } = paperTokens[theme]
    const violet = theme === "light" ? "#6146ca" : "#bdaaff"
    for (const role of ["primary", "secondary"]) {
      for (const item of ["mark", "tab", "Smithers", "Flows"]) {
        const file = `logos/${role}/${item}-${theme}.svg`
        const svg = read(file)
        const symbol = item === "tab" ? tab : full
        const expected = role === "primary" ? [symbol] : [symbol, accent]
        const shapes = paths(svg)
        if (item === "Smithers" || item === "Flows") shapes.pop() // outlined lettering
        assert.deepEqual(shapes, expected, file)
        const fills = new Set(svg.match(/#[a-f0-9]{6}/gi))
        assert.deepEqual(fills, new Set([ink, role === "primary" ? violet : signal]), file)
      }
    }
  }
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
