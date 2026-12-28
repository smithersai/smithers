export {}

// The generated tables stay usable without scripting. Filter from the leaves
// so matching a package reveals its repository and every intermediate group.
const search = document.querySelector<HTMLInputElement>("#project-search")!
const status = document.querySelector<HTMLElement>("#project-results")!
const reset = document.querySelector<HTMLButtonElement>("#project-reset")!
const table = document.querySelector<HTMLTableElement>("main > table")!
const expanded = new Set<HTMLDetailsElement>()
const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tr[data-source]"), row => {
  const heading = row.cells[0]!
  const toggle = heading.querySelector("details")
  const children = toggle ? row.nextElementSibling as HTMLTableRowElement : null
  const npm = row.querySelector("td a")?.getAttribute("aria-label")?.split(" on npm")[0]
  const text = [heading.querySelector("a")?.textContent, heading.querySelector("small")?.textContent, npm]
  return { row, toggle, children, text: text.join(" ").toLowerCase() }
}).reverse()

let filtering = false
function filter() {
  const query = search.value.trim().toLowerCase()
  if (!filtering) {
    expanded.clear()
    for (const { toggle } of rows) if (toggle?.open) expanded.add(toggle)
  }
  let matches = 0
  for (const { row, toggle, children, text } of rows) {
    const match = text.includes(query)
    const descendant = !!children?.querySelector("tr[data-source]:not([hidden])")
    row.hidden = !match && !descendant
    if (match) matches++
    if (toggle && children) {
      // Breadcrumb rows retain their source links while the matched rows
      // below keep the normal description, stats and package controls.
      const context = !match && descendant
      row.toggleAttribute("data-context", context)
      row.cells[0]!.colSpan = context ? row.cells.length : 1
      toggle.hidden = children.hidden = row.hidden
      toggle.open = query ? descendant : expanded.has(toggle)
      // A description may match only the project. Keep its full package
      // tree available on demand, without counting those rows as matches.
      if (match && !descendant) {
        for (const child of children.querySelectorAll<HTMLElement>("[hidden]")) child.hidden = false
      }
    }
  }
  filtering = !!query
  reset.hidden = !search.value
  table.hidden = matches === 0
  status.textContent = !query ? "" : !matches ? "No matches. Try a project or package name." :
    matches === 1 ? "1 match" : matches + " matches"
}
function clearSearch() {
  search.value = ""
  filter()
  search.focus()
}
search.addEventListener("input", filter)
search.addEventListener("keydown", event => {
  if (event.key === "Escape" && search.value) {
    event.preventDefault()
    clearSearch()
  }
})
reset.addEventListener("click", clearSearch)
document.querySelector<HTMLElement>("#project-filter")!.hidden = false
if (search.value) filter()
