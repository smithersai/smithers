// Native SVG supplies the branching paths, labels and motion. The flowers,
// saplings and seed are small transparent paintings in the same coordinate space.
const panel = (name, title, art) => `
  <svg viewBox="0 0 560 420" role="img" aria-labelledby="${name}-alt" xmlns="http://www.w3.org/2000/svg">
    <title id="${name}-alt">${title}</title>
    <defs>
      <radialGradient id="${name}-light">
        <stop stop-color="#fff6a8" stop-opacity=".42"/>
        <stop offset="1" stop-color="#ffe471" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="${name}-blade" x1="0" y1="1" x2=".5" y2="0">
        <stop stop-color="#116257"/><stop offset=".52" stop-color="#83ab39"/><stop offset="1" stop-color="#e3e684"/>
      </linearGradient>
      <g id="${name}-leaf">
        <path d="M0 0Q-3 -35 38 -41Q40 -7 0 0Z" fill="url(#${name}-blade)" stroke="#cce392"/>
        <path d="M1 -1Q14 -13 36 -39Q18 -15 2 -2" fill="#fbe999"/>
        <path d="M9 -9L11 -23M16 -17L24 -18M21 -23L22 -31" fill="none" stroke="#eff293" opacity=".7"/>
      </g>
    </defs>${art}
  </svg>`

function glow(name, x, y, radius) {
  return `<circle cx="${x}" cy="${y}" r="${radius}" fill="url(#${name}-light)" class="glow"/>`
}
function leaf(name, x, y, angle, size) {
  return `<use href="#${name}-leaf" transform="translate(${x} ${y}) rotate(${angle}) scale(${size})"/>`
}
function painting(name, x, y, width, height) {
  return `<image href="/art/${name}.webp" x="${x}" y="${y}" width="${width}" height="${height}"/>`
}
function folder(x, y, name) {
  return `<g transform="translate(${x + (name === "main" ? 25 : 0)} ${y})">
    <path fill="#df9842" d="M-88 -15H-78L-74 -11H-61V7H-88Z"/>
    <path fill="#ffe89b" d="M-88 -8H-58L-61 8H-88Z"/>
    <text x="${name === "main" ? -10 : 19}" y="6">${name}</text>
  </g>`
}

// Draw the same Bézier three times for the shadow, stem and moving sap.
function conduit(path, color = "#87ba66", width = 6) {
  return `<g fill="none" stroke-linecap="round">
    <path d="${path}" stroke="#0c4336" stroke-width="${width + 3}"/>
    <path d="${path}" stroke="${color}" stroke-width="${width}"/>
    <path d="${path}" stroke="#ffe896" stroke-width="1.6"/>
    <path d="${path}" pathLength="1" stroke="#ffffc0" stroke-width="5" stroke-dasharray=".045 .955" class="stream"/>
  </g>`
}

function lilies() {
  return panel("lilies", "Two folders, fix-login and add-tests, grow from the same main branch.", `
    ${glow("lilies", 280, 321, 91)}
    ${conduit("M280 324 C276 225 125 276 130 152")}
    ${conduit("M280 324 C288 199 430 295 430 152")}
    ${leaf("lilies", 173, 230, -106, 1.4)}${leaf("lilies", 208, 245, -30, .94)}
    ${leaf("lilies", 364, 237, -65, 1.15)}${leaf("lilies", 399, 220, 71, 1.4)}
    ${leaf("lilies", 276, 298, -108, .9)}${leaf("lilies", 290, 284, 49, .8)}
    ${painting("pod", 245, 282, 70, 83)}
    <text x="280" y="398">main</text>
    <g class="bloom">${glow("lilies", 130, 123, 124)}${painting("lotus", 4, 43, 252, 157)}</g>
    <g class="bloom late">${glow("lilies", 430, 123, 124)}${painting("sunlotus", 304, 43, 252, 157)}</g>
    ${folder(130, 29, "fix-login")}${folder(430, 29, "add-tests")}`)
}

function roots() {
  return panel("roots", "Both branches read the same utils.ts. Editing it in fix-login gives that branch its own copy.", `
    <g class="original">${conduit("M131 194C151 280 272 212 280 326", "#cba854")}</g>
    <g class="revised">
      ${conduit("M131 194C132 246 71 266 102 326", "#ffb173")}
      ${glow("roots", 102, 321, 79)}${painting("pod", 68, 286, 68, 77)}
      <text x="102" y="396" class="edited-label">edited</text>
    </g>
    ${conduit("M426 194C398 285 310 219 280 326", "#cba854")}
    ${glow("roots", 280, 321, 84)}${painting("pod", 245, 282, 70, 83)}
    <text x="280" y="396">utils.ts</text>
    <g transform="translate(560 0) scale(-1 1)">${painting("sapling", 307, 41, 238, 215)}</g>
    ${painting("sapling", 317, 53, 213, 201)}
    ${folder(135, 27, "fix-login")}${folder(425, 27, "add-tests")}`)
}

function worktrees() {
  const lines = [
    ["M107 218 C176 207 177 87 284 85 Q312 84 350 72", 72, "main"],
    ["M107 218 C176 200 246 238 350 210", 210, "fix-login"],
    ["M107 218 C216 233 206 357 350 352", 352, "add-tests"]
  ]
  return panel("worktrees", "One Git repository branches into three native folders, each with separate dependencies.", `
    ${lines.map(([d, y, name]) => `<g>
      ${conduit(d, "#ab8448", 10)}
      ${leaf("worktrees", 305, y + 7, -15, 1.36)}
      ${leaf("worktrees", 282, y + 11, 91, .96)}
      ${leaf("worktrees", 319, y + 6, 101, .65)}
      ${glow("worktrees", 241, y + 19, 30)}
      ${folder(456, y, name)}
      <text class="install-label" x="456" y="${y + 39}">node_modules</text>
    </g>`).join("")}
    ${leaf("worktrees", 151, 198, -54, 1.45)}
    ${leaf("worktrees", 158, 235, 170, 1.3)}
    ${glow("worktrees", 72, 219, 99)}${painting("pod", 16, 161, 106, 111)}
    <text x="72" y="302">.git</text>`)
}


// Equal leaflet spacing keeps the two lengths proportional to the measurement.
function fern(length, id, dark, light) {
  const blades = []
  const stem = x => 51 - Math.sin(Math.PI * x / length) * 6
  for (let x = 8; x < length - 18; x += 13) {
    for (const side of [-1, 1]) {
      const t = x / length
      const size = .55 + .54 * Math.sin(t * Math.PI) - .14 * t
      blades.push(`<use href="#blade-${id}" transform="translate(${x} ${stem(x).toFixed(1)}) scale(${size.toFixed(2)} ${(side * size).toFixed(2)})"/>`)
    }
  }
  return `<svg viewBox="0 0 ${length} 100" preserveAspectRatio="none">
    <defs>
      <linearGradient id="shade-${id}" x1="0" y1="1" x2="0" y2="0">
        <stop stop-color="${dark}"/><stop offset=".6" stop-color="${light}"/><stop offset="1" stop-color="#faf0a4"/>
      </linearGradient>
      <g id="blade-${id}">
        <path d="M0 0C-3 -12 4 -23 14 -30L14 -27Q23 -37 36 -42Q35 -34 29 -28L31 -28L22 -17L25 -18Q19 -6 0 0Z" stroke="${dark}" fill="url(#shade-${id})"/>
        <path d="M1 -1Q12 -22 33 -39M8 -12L11 -22M17 -24L25 -25M10 -15L19 -17" stroke="#fff6ab" stroke-width=".85" opacity=".83" fill="none"/>
      </g>
    </defs>
    ${blades.join("")}
    <path d="M1 51Q${length / 2} 39 ${length - 1} 51Q${length / 2} 45 1 56Z" fill="${light}"/>
    <path d="M0 51Q${length / 2} 39 ${length} 51" stroke="#ffeda6" fill="none"/>
    <path d="M${length} 51q-17 -10 -25 0q9 8 25 0" fill="${light}"/>
  </svg>`
}

export function diagrams(html) {
  if (!html.includes("{{lilies}}")) return html
  return html.replace("{{lilies}}", lilies()).replace("{{roots}}", roots()).replace("{{worktrees}}", worktrees())
    .replace("{{fern-long}}", fern(600, "long", "#a25724", "#ffa945"))
    .replace("{{fern-short}}", fern(178, "short", "#20713c", "#a7da48"))
}
