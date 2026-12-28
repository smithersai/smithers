/**
 * The pages the CLI serves on loopback: sign-in callbacks and the runner's
 * status page. They load nothing, so each one carries its own colors and logo.
 *
 * @since 1.0.0
 */

const tab =
  "M60 4H24C12 4 4 12 4 23C4 32 9 38 16 39L20 35.5H28L32 39H41C47 39 47 48 41 48H32L28 44.5H20L16 48H8L4 60H40C52 60 60 52 60 41C60 32 55 26 48 25L44 28.5H36L32 25H23C17 25 17 16 23 16H32L36 19.5H44L48 16H56Z"

const icon = "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>path{fill:#6146ca}@media(prefers-color-scheme:dark){path{fill:#bdaaff}}</style><path d="${tab}"/></svg>`
)

/**
 * The head tags and Smithers Paper colors every page shares. The design
 * package's `surfaces.test.mjs` compares these values with the palette.
 *
 * @private
 * @since 1.0.0
 */
export const head = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#141521" media="(prefers-color-scheme: dark)">
<link rel="icon" href="${icon}">
<style>
  :root { color-scheme: light dark; --paper: #ffffff; --surface: #ffffff; --ink: #181929; --muted: #595f72; --line: #dcdfe8; --brand: #4438bc; --success: #067551; --danger: #b12842; --run: #6146ca; --mark: #6146ca; }
  @media (prefers-color-scheme: dark) { :root { --paper: #141521; --surface: #1b1c2b; --ink: #f5f4ff; --muted: #b4b6cb; --line: #3c3e55; --brand: #bdb3ff; --success: #68deb0; --danger: #ff90a0; --run: #c3aeff; --mark: #bdaaff; } }
  body { background: var(--paper); color: var(--ink); font: 16px/1.5 Geist, system-ui, sans-serif; margin: 0; }
  .mark { display: block; fill: var(--mark); height: 32px; width: 32px; }
</style>`

/**
 * The logo, drawn in the page's own colors.
 *
 * @private
 * @since 1.0.0
 */
export const mark = `<svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><path d="${tab}"/></svg>`

/**
 * A page that says one thing. `title` and `message` are the CLI's own words,
 * never a value a request supplied. `script` can replace the text of
 * `#status`.
 *
 * @private
 * @since 1.0.0
 */
export const notice = (title: string, message: string, script?: string): string =>
  `<!doctype html>
<html lang="en">
<head>
${head}
<title>${title}</title>
<style>
  main { box-sizing: border-box; margin: 0 auto; max-width: 480px; padding: 20vh 24px 24px; }
  h1 { font-size: 24px; letter-spacing: -.02em; line-height: 1.25; margin: 24px 0 8px; }
  p { color: var(--muted); margin: 0; }
</style>
</head>
<body><main>${mark}<h1>${title}</h1><p id="status" role="status">${message}</p></main>${
    script === undefined ? "" : `<script>${script}</script>`
  }</body>
</html>
`
