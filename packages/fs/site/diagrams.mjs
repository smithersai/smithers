// Native SVG supplies the branching paths, labels and motion. The flowers,
// saplings and seed are small transparent paintings in the same coordinate space.
const panel = (name, title, art, viewBox = "0 0 560 420") => `
  <svg viewBox="${viewBox}" role="img" aria-labelledby="${name}-alt" xmlns="http://www.w3.org/2000/svg">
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
    <text class="branch-name" x="${name === "main" ? -10 : 19}" y="6">${name}</text>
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

// The three environments grow from one repository.
function fileTree(x, label, device, top, mirror, delay) {
  const flower = label === "Cloud" ? "sunlotus" : "lotus"
  return `<g transform="translate(${x} 0)" style="--delay:${delay}s">
    <g stroke="#ffebaa" stroke-width="3.5" stroke-linejoin="round" fill="url(#lilies-glass)">${device}</g>
    <g transform="scale(${mirror} 1)">
      <g class="shoot">
        ${conduit(`M0 300 C0 240 -19 232 3 191 Q16 167 1 ${top + 68}`)}
        ${conduit("M-6 242 Q-9 218 -48 207", "#88ae45", 4)}
        ${conduit("M1 197 Q11 180 49 176", "#88ae45", 4)}
        ${leaf("lilies", -5, 241, 13, 1.07)}
        ${leaf("lilies", 5, 189, -67, .88)}
        ${leaf("lilies", -27, 216, -102, .69)}
        ${leaf("lilies", 27, 181, 54, .81)}
      </g>
      <g class="bloom">
        ${glow("lilies", 0, top + 65, 91)}
        ${painting(flower, -91, top, 182, 114)}
      </g>
    </g>
    <use href="#lilies-folder" transform="translate(0 304) scale(1.3)"/>
    <g class="buds">
      <use href="#lilies-folder" x="${-48 * mirror}" y="197"/>
      <use href="#lilies-folder" x="${49 * mirror}" y="163"/>
    </g>
    <text x="0" y="-13">${label}</text>
  </g>`
}

function lilies() {
  const laptop = `
    <rect x="-65" y="253" width="130" height="86" rx="8"/>
    <path d="M-65 337H65L80 348Q79 355 68 355H-68Q-79 355 -80 348Z" fill="#9db997"/>
    <path d="M-78 348H78M-15 342H15" stroke-width="2"/>`
  const cloud = `
    <path d="M-49 352C-96 348 -93 287 -55 284C-49 263 -35 260 -24 263C-6 226 45 240 44 275C89 270 99 350 53 352Z"/>
    <path d="M-55 284Q-48 283 -41 287M44 275Q37 275 31 280M-24 263Q-17 264 -13 269" fill="none" stroke-width="2"/>`
  const browser = `
    <rect x="-69" y="248" width="138" height="103" rx="12"/>
    <path d="M-68 273H68" stroke-width="2"/>
    <path d="M-54 261H-25" stroke-width="7" stroke-dasharray=".1 12" stroke-linecap="round"/>
    <rect x="-12" y="258" width="67" height="6" rx="3" stroke="none" fill="#e2f8ce" opacity=".8"/>`
  return panel("lilies", "One main repo sprouts Grove file systems on your computer, in the cloud and in your browser.", `
    <defs>
      <linearGradient id="lilies-glass" x1="0" y1="0" x2=".25" y2="1">
        <stop stop-color="#519e90"/><stop offset=".56" stop-color="#0a504f"/><stop offset="1" stop-color="#092f3f"/>
      </linearGradient>
      <g id="lilies-folder" stroke-linejoin="round">
        <path d="M-18 -12Q-18 -15 -14 -15H-6L-1 -10H15V12H-18Z" fill="#db8030" stroke="#ffe38d" stroke-width="2"/>
        <path d="M-18 12L-14 -5H19L15 12Z" fill="#ffdc78" stroke="#fff2b1" stroke-width="2"/>
      </g>
    </defs>
    <g class="rooting">
      ${conduit("M280 409C223 373 87 409 87 349", "#ae6c32", 8)}
      ${conduit("M280 409Q274 385 280 348", "#ae6c32", 8)}
      ${conduit("M280 409C337 373 473 409 473 349", "#ae6c32", 8)}
      ${leaf("lilies", 182, 390, -107, .72)}
      ${leaf("lilies", 378, 390, 22, .72)}
    </g>
    ${glow("lilies", 280, 411, 68)}
    <use href="#lilies-folder" transform="translate(280 409) scale(1.22)"/>
    <text x="280" y="455">Main repo</text>
    ${fileTree(87, "Local", laptop, 24, 1, 0)}
    ${fileTree(280, "Cloud", cloud, 0, 1, .25)}
    ${fileTree(473, "Browser", browser, 24, -1, .5)}`, "0 -44 560 510")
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
    ${lines.map(([d, y, name]) => `<g class="worktree">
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
