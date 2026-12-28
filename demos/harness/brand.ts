import { paperTokens } from "@smthrs/ui/design"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

/**
 * Smithers Paper scheme used by recorded slides, captions and the Review App.
 *
 * @since 1.0.0
 */
export type PaperScheme = "light" | "dark"

const readAsset = (path: string): Buffer => readFileSync(resolve(import.meta.dirname, "../..", path))

const face = (family: string): string =>
  `@font-face { font-family: ${family}; font-weight: 100 900; src: url(data:font/woff2;base64,${
    readAsset(`packages/ci/scripts/site/fonts/${family}.woff2`).toString("base64")
  }) format("woff2"); }`

/**
 * Geist and Geist Mono embedded as data URLs, so a recording or a Review App
 * opened from disk never falls back to the fonts of the machine it runs on.
 *
 * @since 1.0.0
 */
export const brandFontFaces: string = [face("Geist"), face("GeistMono")].join("\n")

const markArtwork = (scheme: PaperScheme): string =>
  readAsset(`packages/smithers/ui/design/logos/primary/mark-${scheme}.svg`).toString("utf8")

/**
 * The approved primary Double Take drawing for one scheme, sized for inline use.
 *
 * @since 1.0.0
 */
export const brandMark = (scheme: PaperScheme, size: number): string => {
  const artwork = markArtwork(scheme)
  const drawing = artwork.slice(artwork.indexOf(">") + 1, artwork.lastIndexOf("</svg>"))
  return `<svg class="mark" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 64 64">${drawing}</svg>`
}

/**
 * Logo color of one scheme: violet on light grounds, lavender on dark ones.
 *
 * @since 1.0.0
 */
export const brandMarkColor = (scheme: PaperScheme): string => {
  const fill = /<path fill='(#[0-9a-f]{6})'/.exec(markArtwork(scheme))?.[1]
  if (fill === undefined) throw new Error(`The ${scheme} mark has no fill`)
  return fill
}

/**
 * Paper roles for one scheme as CSS custom properties (`--sm-ink`, `--sm-sans`, …).
 *
 * @since 1.0.0
 */
export const paperDeclarations = (scheme: PaperScheme): string =>
  Object.entries({ ...paperTokens.common, ...paperTokens[scheme] })
    .map(([role, value]) => `--sm-${role}: ${value};`)
    .join(" ")

/**
 * Page ground of recorded slides, in the `0xrrggbb` form ffmpeg filters take.
 *
 * @since 1.0.0
 */
export const paperGround = (scheme: PaperScheme): string => paperTokens[scheme].paper.replace("#", "0x")

const terminal = paperTokens.dark

/**
 * Dark Paper as the one-line JSON theme a `vhs` tape takes. Every ANSI color
 * maps to a Paper role, so output a tool prints in cyan or blue stays on brand.
 *
 * @since 1.0.0
 */
export const terminalTheme: string = JSON.stringify({
  name: "Smithers Paper",
  background: terminal.paper,
  foreground: terminal.ink,
  cursor: terminal.brand,
  selection: terminal.line,
  black: terminal.line,
  brightBlack: terminal.rule,
  red: terminal.danger,
  brightRed: terminal.danger,
  green: terminal.success,
  brightGreen: terminal.success,
  yellow: terminal.warning,
  brightYellow: terminal.signal,
  blue: terminal.ran,
  brightBlue: terminal.ran,
  magenta: terminal.brand,
  brightMagenta: terminal.run,
  cyan: terminal.focus,
  brightCyan: terminal.focus,
  white: terminal.muted,
  brightWhite: terminal.ink
})

/**
 * Terminal font of a `vhs` tape. `vhs` can only use an installed TTF or OTF, so
 * a machine without Geist Mono records in its own monospace font.
 *
 * @since 1.0.0
 */
export const terminalFont = "Geist Mono, GeistMono, Menlo, monospace"

/**
 * Loads every embedded face before a screenshot and fails when one is missing.
 *
 * @since 1.0.0
 */
export const settleBrandFonts = async (page: { evaluate(script: string): Promise<unknown> }): Promise<void> => {
  const loaded = await page.evaluate(
    "Promise.all(Array.from(document.fonts, face => face.load())).then(faces => faces.map(face => face.status))"
  )
  if (!Array.isArray(loaded) || loaded.length !== 2 || loaded.some((status) => status !== "loaded")) {
    throw new Error("The embedded Geist fonts did not load")
  }
}
