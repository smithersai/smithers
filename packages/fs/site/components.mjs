import {
  alertBox, button, choice, dialog, disclosure, el, empty, field, fileRow, icon, iconAction, icons,
  input, menu, panel, progress, selector, status, storageMeter, table, tabs, tooltip, validation
} from "/app/controls.mjs"

const nav = document.querySelector("nav")
const main = document.querySelector("main")
const line = (...nodes) => {
  const row = el("div", null, "line")
  row.append(...nodes)
  return row
}
const note = text => el("p", text)
const api = text => el("code", text)
const parts = []
function group(id, title, description, ...examples) {
  const link = el("a", title)
  link.prepend(el("span", String(parts.length + 1).padStart(2, "0")))
  link.href = "#" + id
  nav.append(link)
  const section = el("section")
  section.id = id
  section.append(el("h2", title), note(description), ...examples)
  main.append(section)
  parts.push({ link, section })
}
function figure(label, node) {
  const item = el("figure")
  item.append(node, el("figcaption", label))
  return item
}

const feedback = status("Ready")
const action = label => () => { feedback.textContent = label }
const primary = click => button("Choose a folder", click, "", { variant: "primary" })
const disabled = button("Open repo")
disabled.disabled = true
const working = button("Opening…")
working.disabled = true
working.setAttribute("aria-busy", "true")
group("actions", "Buttons & icons", "The leaf and twig come from the homepage. Tab through the controls, then use Space or Enter to press them.",
  panel("Actions",
    line(primary(action("Folder action pressed")), button("Open repo", action("Open action pressed")),
      button("Cancel", action("Cancelled"), "", { variant: "quiet" }),
      tooltip(iconAction("Refresh", "retry", action("Refreshed")), "Refresh example")),
    line(disabled, working, feedback), api('button("Choose a folder", onChoose, "", { variant: "primary" })')),
  panel("Icon set", line(...icons.map(name => figure(name, icon(name)))), api('iconAction("Refresh", "retry", onRefresh)')))

const colors = ["pond", "pine", "bark", "ink", "sage", "shoot", "gold", "clay"]
const swatches = colors.map(name => {
  const chip = el("div", null, "swatch")
  chip.style.background = "var(--grove-" + name + ")"
  chip.title = getComputedStyle(document.documentElement).getPropertyValue("--grove-" + name)
  return figure(name, chip)
})
group("foundations", "Foundations", "Use the forest behind the scene and solid pine beneath working text. Gold marks focus. Clay accompanies written errors.",
  panel("Color tokens", line(...swatches), api("var(--grove-ink) · var(--grove-gold) · var(--grove-shoot)")),
  panel("Type & spacing", el("h2", "Your workspace"), note("Newsreader italic for titles. Geist for controls, status and instructions. Geist Mono for code and paths."),
    api("src/grove.mjs   ·   --grove-gap 12px   ·   --grove-hit 46px")))

const repo = input("Repository", { placeholder: "owner/repository" })
const result = el("p", null, "g-alert")
result.setAttribute("role", "status")
const check = () => {
  const ok = /^[\w.-]+\/[\w.-]+$/.test(repo.value)
  validation(repo, ok ? "" : "Enter the owner and repository separated by a slash.", result)
  if (ok) result.textContent = "Repository format looks good."
  else repo.focus()
}
const form = el("form")
form.onsubmit = event => { event.preventDefault(); check() }
form.append(line(field("Repository", repo), button("Check format", null, "", { type: "submit" })), result)
repo.oninput = () => validation(repo, "", result)
const unavailable = input("Unavailable")
unavailable.disabled = true
const branch = selector("Branch", ["main", "canopy", "pond"])
const radios = el("fieldset")
radios.append(el("legend", "Example layout"), line(choice("List", "radio", "layout"), choice("Table", "radio", "layout")))
radios.querySelector("input").checked = true
group("fields", "Inputs & choices", "Check validation without sending any requests. Try the selector with arrow keys.",
  panel("Text and validation", form, field("Disabled input", unavailable), api("input(label, options) · field(label, control, hint) · validation(control, message, region)")),
  panel("Choices", line(field("Branch", branch), radios), line(choice("Show file sizes"), choice("Show previews", "switch")),
    api('selector(label, values) · choice("Show previews", "switch")')))

const chosen = status("No action chosen", "waiting")
const example = input("Public GitHub repository", { placeholder: "owner/repository" })
const advanced = disclosure("Advanced", field("Public GitHub repository", example, "Example only. No request is sent."))
group("navigation", "Navigation", "Use arrow keys, Home and End in the tabs and action menu. Escape closes the menu.",
  panel("Disclosure and actions", advanced,
    line(menu("Actions", [["Fork", () => { chosen.textContent = "Fork selected" }], ["Download", () => { chosen.textContent = "Download selected" }]]), chosen),
    api("disclosure(label, ...nodes) · menu(label, entries)")),
  panel("Tabs", tabs("Preview", [["Files", note("Preview files on the active branch.")], ["Storage", note("Compare logical bytes across branches.")]]),
    api("tabs(label, [[title, panel], …])")))

const modal = dialog("Close this example?", note("This dialog demonstrates focus and dismissal. It never changes any files."))
const popover = panel("About the examples", note("Click outside or press Escape to return."))
popover.classList.add("g-float")
popover.popover = "auto"
const trigger = button("Show popover")
trigger.popoverTargetElement = popover
group("overlays", "Overlays", "Native popovers and modal dialogs handle focus return. Tooltips also work with keyboard focus.",
  panel("Dialog, popover and tooltip", line(button("Open dialog", () => modal.showModal()), trigger,
    tooltip(iconAction("Dismiss", "close", event => event.currentTarget.blur()), "Dismiss")), modal, popover,
    api('dialog(title, ...nodes) · tooltip(control, hint) · panel(title, ...nodes)')))

const search = input("Find a file", { type: "search" })
const rows = el("div")
const detail = status("Select a sample file", "waiting")
search.oninput = () => {
  rows.replaceChildren()
  for (const path of ["README.md", "src/branches.mjs", "src/storage.mjs"]) {
    if (!path.toLowerCase().includes(search.value.toLowerCase())) continue
    const row = fileRow(path, () => {
      rows.querySelector("[aria-current]")?.removeAttribute("aria-current")
      row.setAttribute("aria-current", "true")
      detail.textContent = path + " selected"
    })
    rows.append(row)
  }
  if (!rows.childElementCount) rows.append(empty("No matching files."))
}
search.oninput()
group("files", "Files & tables", "Filter the sample list or select a file. Cards collect controls that belong to the same task.",
  panel("Search and file rows", search, rows, detail, api('input("Find a file", { type: "search" }) · fileRow(path, onSelect)')),
  panel("Branch table", table("Sample branches", ["Branch", "Files", "Size"], [["main", "3", "640 B"], ["grove", "4", "768 B"]]),
    api("table(label, headings, rows)")))

const meter = document.querySelector("#meter").content.firstElementChild.cloneNode(true)
const render = storageMeter(meter)
const states = {
  "Shared": [2, { full: 12, used: 8, shared: 4, private: 4, saved: 4 }],
  "Zero": [1, { full: 0, used: 0, shared: 0, private: 0, saved: 0 }],
  "Unavailable": [1, null], "No project": [0, null]
}
render(...states.Shared)
const fixture = selector("Storage example", Object.keys(states))
fixture.onchange = () => render(...states[fixture.value])
meter.onkeydown = e => { if (e.key === "Escape") { meter.open = false; meter.querySelector("summary").focus() } }
group("storage-meter", "Storage meter", "Sample data only. Expand the real tab meter, then compare an empty project, unknown sizes and zero bytes.",
  panel("Example values", field("Storage example", fixture), meter, api("storageMeter(element)(branchCount, totals)")))

const load = progress("Example progress", 35)
const amount = status("35% complete", "waiting")
const fail = () => {
  const warning = alertBox("The example couldn’t load. Your changes are still here.", () => {
    warning.replaceWith(line(status("Example restored"), button("Reset example", () => recovery.replaceChildren(fail()))))
  })
  return warning
}
const recovery = el("div")
recovery.append(fail())
group("feedback", "Feedback", "Pair color with text and offer a safe next action. These controls operate only on the examples.",
  panel("Status and loading", line(status("Connected"), status("Waiting", "waiting"), status("Offline", "offline")),
    line(load, amount, button("Advance", () => {
      load.value = load.value === 100 ? 0 : Math.min(100, load.value + 20)
      amount.textContent = load.value + "% complete"
    })), line(progress("Loading"), "Loading…"), api("status(text, tone) · progress(label, value)")),
  panel("Empty and recovery states", empty("No matching files."), recovery, api("empty(message) · alertBox(message, onRetry)")))

function markGroup() {
  const active = parts.findLast(({ section }) => section.getBoundingClientRect().top <= 145) ?? parts[0]
  for (const part of parts) {
    if (active === part) part.link.setAttribute("aria-current", "location")
    else part.link.removeAttribute("aria-current")
  }
}
addEventListener("scroll", markGroup, { passive: true })
parts.find(({ link }) => link.hash === location.hash)?.section.scrollIntoView()
markGroup()
