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
