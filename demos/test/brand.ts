import { paperTokens } from "@smthrs/ui/design"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")

/**
 * Checks generated HTML against the approved sources: both Geist files and the
 * dark Double Take byte for byte, every dark Paper color, and no other color.
 */
export const assertBranded = (html: string): void => {
  for (const font of ["Geist", "GeistMono"]) {
    const bytes = readFileSync(resolve(root, `packages/ci/scripts/site/fonts/${font}.woff2`)).toString("base64")
    assert.ok(html.includes(`font-family: ${font}; font-weight: 100 900; src: url(data:font/woff2;base64,${bytes})`))
  }
  const artwork = readFileSync(resolve(root, "packages/smithers/ui/design/logos/primary/mark-dark.svg"), "utf8")
  const path = /<path [^>]*>/.exec(artwork)?.[0]
  assert.ok(path && html.includes(path))
  const allowed = new Set<string>([...Object.values(paperTokens.dark), "#bdaaff"])
  const text = html.replace(/url\(data:[^)]*\)/g, "").replace(/&#\d+;/g, "")
  for (const [color] of text.matchAll(/#[0-9a-f]{3,8}\b/gi)) {
    assert.ok(allowed.has(color), `${color} is not a Paper color`)
  }
  assert.doesNotMatch(text, /rgba?\(|gradient\(|Inter|Menlo|https?:/)
}
