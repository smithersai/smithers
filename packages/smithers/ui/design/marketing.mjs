// Shared artwork for social previews and presentation covers. Keep the logo
// paths intact so a different font on the render host can't change the lockup.
import { readFileSync } from "node:fs"
import { paperTokens } from "../src/design/tokens.ts"

const read = path => readFileSync(new URL(path, import.meta.url), "utf8")
const art = (name, mode, x, y, scale) => {
  const svg = read("./logos/primary/" + name + "-" + mode + ".svg")
  const content = svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>"))
  return `<g transform="translate(${x} ${y}) scale(${scale})">${content}</g>`
}

export const cards = {
  ci: ["CI", "Reuse passing checks across pull requests and agent runs.", "ci.smithers.sh"],
  factory: ["Factory", "Build software from editable prompts.", "factory.smithers.sh"],
  bazel: ["For Bazel engineers", "Explore how Smithers runs and reuses checks.", "smithers.sh"],
  trees: ["Trees", "Give each agent a folder without copying the whole repo.", "trees.smithers.sh"],
  flows: ["Flows", "Build agent workflows with visual blocks.", "flows.smithers.sh"],
  agent: ["Agent", "Review code and its checks in your terminal.", "agent.smithers.sh"],
  agents: ["Agents", "Give your connected model a task in an isolated session.", "smithers.sh/agents"],
  cloud: ["Cloud", "A shared remote cache for Smithers CI.", "smithers.sh/pricing"],
  "open-source": ["Open source", "Explore our libraries, packages and repositories.", "smithers.sh/open-source"],
  brand: ["Brand assets", "Logos, colors and typography for Smithers.", "smithers.sh/brand"],
  docs: ["Documentation", "Build your first flow and run it locally.", "smithers.sh/docs"],
  dub: ["Dub", "Browser automation for coding agents.", "dangerouslyusebrowser.smithers.sh"],
}

function grid(p) {
  return `<defs><pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse">
    <circle cx="12" cy="12" r="1.6" fill="${p.gridDot}"/>
  </pattern></defs>`
}

// The paths end outside the logo's clear space. The single yellow port
// carries the Flows start signal without recoloring the primary mark.
function connections(p) {
  return `<g stroke-linejoin="round" stroke-width="4" stroke="${p.rule}" fill="none">
    <path d="M-24 52H82Q108 52 108 78V267Q108 293 134 293H204"/>
    <path d="M-24 171H20Q46 171 46 197V367Q46 393 72 393H135"/>
    <path d="M-24 515H62Q88 515 88 489V477Q88 451 114 451H190Q216 451 216 477V656"/>
    <circle cx="108" cy="171" r="10" fill="${p.paper}"/>
    <circle cx="135" cy="393" r="10" fill="${p.paper}"/>
    <circle cx="204" cy="293" r="14" fill="${p.signal}" stroke="${p.ink}"/>
  </g>`
}

export function socialCard() {
  const p = paperTokens.dark
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <title>Smithers</title>
  ${grid(p)}
  <rect width="1200" height="630" fill="${p.paper}"/>
  <rect width="1200" height="630" fill="url(#dots)"/>
  ${connections(p)}
  <g transform="translate(1200 630) rotate(180)">${connections(p)}</g>
  ${art("Smithers", "dark", 278, 232.2, 4.6)}
</svg>
`
}

// A 16:9 slide shows 22.5 units more above and below the 1200x630 social card.
// The canvas and its connections run past both crops so neither leaves a gap.
export function coverArtwork(mode, height = 630) {
  const p = paperTokens[mode]
  const top = (630 - height) / 2
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${height}" viewBox="0 ${top} 1200 ${height}">
    ${grid(p)}
    <rect y="-48" width="1200" height="726" fill="${p.paper}"/>
    <rect x="660" y="-48" width="540" height="726" fill="${p.wash}"/>
    <rect x="660" y="-48" width="540" height="726" fill="url(#dots)"/>
    <path d="M660 -48V678" stroke="${p.line}" stroke-width="2"/>
    <g stroke="${p.rule}" stroke-width="4" fill="none">
      <path d="M606 86H797Q825 86 825 58V-48 M727 86V160Q727 188 755 188H778 M947 -48V58Q947 86 975 86H1220"/>
      <path d="M723 678V564Q723 536 751 536H979Q1007 536 1007 564V678 M1108 678V533Q1108 505 1136 505H1220"/>
      <circle cx="727" cy="86" r="9" fill="${p.paper}"/>
      <circle cx="606" cy="86" r="12" fill="${p.signal}" stroke="${p.ink}"/>
      <circle cx="778" cy="188" r="9" fill="${p.paper}"/>
      <circle cx="916" cy="536" r="9" fill="${p.paper}"/>
    </g>
    ${art("Smithers", mode, 66, 57, 1.65)}
    ${art("mark", mode, 786, 171, 4.5)}
  </svg>`
}
