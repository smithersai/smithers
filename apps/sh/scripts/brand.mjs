import { cards } from "../../../packages/smithers/ui/design/marketing.mjs"

// Emit real links at build time so viewing and downloading artwork needs no JavaScript.
export function logoBoards() {
  return ["Primary", "Secondary"].flatMap(role => ["Light", "Dark"].map(mode => {
    const caption = role + " · " + mode
    const versions = ["wordmark", "symbol"].map(shape => {
      const id = [shape, role, mode].join("-").toLowerCase()
      const file = "/brand-assets/smithers-" + id
      const links = ["SVG", "PNG"].map(format =>
        `<a href="${file}.${format.toLowerCase()}" download aria-label="Download ${role.toLowerCase()} ${shape} for ${mode.toLowerCase()} backgrounds as ${format}"><svg aria-hidden="true"><use href="#download"/></svg>${format}</a>`
      ).join("")
      return `<div class="${shape}">
        <img src="${file}.svg" alt="Smithers ${shape}" width="${shape === "symbol" ? 64 : 140}" height="${shape === "symbol" ? 64 : 36}">
        <div class="downloads">${links}</div>
      </div>`
    }).join("")
    return `<article class="board ${mode.toLowerCase()}">
      <h3>${caption}</h3>
      ${versions}
    </article>`
  })).join("\n")
}

// Unlisted campaign artwork stays out of both the picker and the archive.
export const cardDownloads = [
  { label: "Smithers", path: "/social-card.png", filename: "smithers-home.png" },
  ...Object.entries(cards)
    .filter(([id]) => id !== "bazel")
    .map(([id, [label]]) => {
      const filename = "smithers-" + id + ".png"
      return { label, path: "/brand-assets/" + filename, filename }
    })
    .sort((a, b) => a.label.localeCompare(b.label, "en")),
]

export function socialCards() {
  return cardDownloads.map(({ label, path, filename }) =>
    `<a href="${path}" download="${filename}">${label}</a>`
  ).join("\n")
}
