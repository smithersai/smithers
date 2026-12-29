// Shared DOM primitives for the workspace and the interactive reference.
// Use textContent for all labels. SVG paths below are fixed artwork.
import { size } from "./storage.mjs"

export function el(tag, text, name) {
  const node = document.createElement(tag)
  if (name) node.className = name
  if (text != null) node.textContent = text
  return node
}
const glyphs = {
  folder: "M3 18V6q0-2 2-2h4l3 3h7q2 0 2 2v2M5 20q-2 0-2-2l2-7h18l-2 7q-.5 2-3 2z",
  leaf: "M3 21Q6 12 16 8M6 16Q1 4 21 3Q20 22 6 16Z",
  file: "M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4",
  branch: "M6 7v10m0-4q12 0 12-6M3 4a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 20a3 3 0 1 0 6 0a3 3 0 1 0-6 0M15 4a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  close: "M5 5l14 14M19 5 5 19", down: "m6 9 6 6 6-6",
  search: "M3 10a7 7 0 1 0 14 0a7 7 0 1 0-14 0M15 15l6 6",
  check: "m3 12 6 6L21 5", retry: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
  arrow: "M2 12h20l-7-7m7 7-7 7M11 12Q4 11 4 5q7 1 7 7Zm2 0q1 6-5 7q0-6 5-7Z"
}
export const icons = Object.keys(glyphs)
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("class", "g-icon")
  const path = document.createElementNS(svg.namespaceURI, "path")
  path.setAttribute("d", glyphs[name])
  svg.append(path)
  return svg
}

export function button(label, click, name = "", { variant = "secondary", type = "button", mark } = {}) {
  const node = el("button", null, ("g-button g-" + variant + " " + name).trim())
  node.type = type
  node.onclick = click
  if (mark) node.append(icon(mark))
  node.append(el("span", label))
  if (variant === "primary") node.append(icon("arrow"))
  return node
}
export function iconAction(label, mark, click) {
  const node = button("", click, "g-icon-action", { mark })
  node.setAttribute("aria-label", label)
  return node
}

let seq = 0
const id = () => "grove-control-" + ++seq
export function tooltip(target, text) {
  const wrap = el("span", null, "g-tip")
  const tip = el("span", text)
  tip.id = id()
  tip.setAttribute("role", "tooltip")
  target.setAttribute("aria-describedby", tip.id)
  wrap.append(target, tip)
  wrap.onkeydown = event => { if (event.key === "Escape") tip.hidden = true }
  wrap.onfocusin = wrap.onpointerenter = () => { tip.hidden = false }
  return wrap
}

export function input(label, { type = "text", placeholder = label, required = false } = {}) {
  const node = el("input", null, "g-input")
  node.id = id()
  node.setAttribute("aria-label", label)
  node.type = type
  node.required = required
  node.placeholder = placeholder
  return node
}
export function validation(control, message, region) {
  control.setAttribute("aria-invalid", String(!!message))
  if (message) {
    if (!region.id) region.id = id()
    control.setAttribute("aria-errormessage", region.id)
  } else control.removeAttribute("aria-errormessage")
  region.textContent = message
}
export function field(label, control, hint) {
  const group = el("div", null, "g-field")
  const title = el("label", label)
  if (!control.id) control.id = id()
  title.htmlFor = control.id
  group.append(title, control)
  if (hint) {
    const note = el("small", hint)
    note.id = id()
    control.setAttribute("aria-describedby", note.id)
    group.append(note)
  }
  return group
}
export function selector(label, values = []) {
  const node = el("select", null, "g-input")
  node.setAttribute("aria-label", label)
  node.append(...values.map(v => new Option(v, v)))
  return node
}
export function choice(label, type = "checkbox", name = "") {
  const wrap = el("label", null, "g-choice")
  const check = el("input")
  check.type = type === "radio" ? "radio" : "checkbox"
  if (type === "switch") check.setAttribute("role", "switch")
  if (name) check.name = name
  wrap.append(check, label)
  return wrap
}
export function disclosure(label, ...contents) {
  const node = el("details", null, "g-disclosure")
  const toggle = el("summary", label)
  toggle.append(icon("down"))
  node.append(toggle, ...contents)
  return node
}
export function menu(label, items) {
  // An action disclosure keeps ordinary buttons and native Tab order.
  const trigger = button(label, null, "g-trigger")
  trigger.append(icon("down"))
  const list = el("div", null, "g-float g-menu")
  list.popover = "auto"
  list.setAttribute("role", "group")
  list.setAttribute("aria-label", label)
  trigger.popoverTargetElement = list
  const actions = items.map(([name, select]) => button(name, () => {
    list.hidePopover()
    trigger.focus()
    select()
  }, "", { variant: "quiet" }))
  list.append(...actions)
  list.ontoggle = () => {
    if (list.matches(":popover-open")) actions[0].focus()
  }
  list.onkeydown = event => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    const i = actions.indexOf(document.activeElement)
    const next = event.key === "Home" ? 0 : event.key === "End" ? actions.length - 1 :
      (i + (event.key === "ArrowUp" ? -1 : 1) + actions.length) % actions.length
    actions[next].focus()
  }
  const wrap = el("span", null, "g-anchor")
  wrap.append(trigger, list)
  return wrap
}

export function tabs(label, entries) {
  const wrap = el("div", null, "g-tabs")
  const row = el("div")
  row.setAttribute("role", "tablist")
  row.setAttribute("aria-label", label)
  wrap.append(row)
  function select(i) {
    entries.forEach(([, panel], j) => {
      panel.hidden = i !== j
      row.children[j].tabIndex = i === j ? 0 : -1
      row.children[j].setAttribute("aria-selected", String(i === j))
    })
  }
  entries.forEach(([name, panel], i) => {
    const tab = button(name, () => select(i), "", { variant: "quiet" })
    tab.id = id()
    panel.id = id()
    tab.setAttribute("role", "tab")
    tab.setAttribute("aria-controls", panel.id)
    panel.setAttribute("role", "tabpanel")
    panel.setAttribute("aria-labelledby", tab.id)
    panel.tabIndex = 0
    row.append(tab)
    wrap.append(panel)
    tab.onkeydown = event => {
      const n = entries.length
      const next = { ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 }[event.key]
      if (!Number.isInteger(next)) return
      event.preventDefault()
      select(next)
      row.children[next].focus()
    }
  })
  select(0)
  return wrap
}

export function panel(title, ...content) {
  const node = el("section", null, "g-panel")
  node.append(el("h3", title), ...content)
  return node
}
export function dialog(title, ...content) {
  const modal = el("dialog", null, "g-float")
  const heading = el("h3", title)
  heading.id = id()
  modal.setAttribute("aria-labelledby", heading.id)
  modal.append(heading, ...content, button("Close", () => modal.close()))
  return modal
}
export function status(text, tone = "ready") {
  const node = el("span", text, "g-status g-" + tone)
  node.setAttribute("role", "status")
  return node
}
export function alertBox(message, recover) {
  const box = el("div", null, "g-alert")
  const text = el("span", message)
  text.setAttribute("role", "alert")
  box.append(text)
  if (recover) box.append(button("Try again", recover, "", { mark: "retry" }))
  return box
}
export function progress(name, value) {
  const node = el("progress", null, "g-progress")
  node.setAttribute("aria-label", name)
  node.max = 100
  if (value != null) node.value = value
  return node
}
export function empty(text) {
  const node = el("p", null, "g-empty")
  node.append(icon("leaf"), text)
  return node
}
export function fileRow(path, click) {
  const node = button(path, click, "g-file", { variant: "quiet", mark: "file" })
  node.title = path
  return node
}
export function table(label, headings, rows) {
  const node = el("table", null, "g-table")
  node.createCaption().textContent = label
  const head = node.createTHead().insertRow()
  for (const text of headings) {
    const cell = el("th", text)
    cell.scope = "col"
    head.append(cell)
  }
  const body = node.createTBody()
  for (const row of rows) {
    const tr = body.insertRow()
    for (const value of row) tr.insertCell().textContent = value
  }
  return node
}

export function storageMeter(meter, status = meter.querySelector('[role="status"]')) {
  const idle = meter?.querySelector(".storage-info").textContent
  return function showStorage(count, totals) {
    const text = totals ? size(totals.used) + " used · " + size(totals.saved) + " saved"
      : count ? "Usage unavailable" : "No project open"
    if (status.textContent !== text) status.textContent = text
    if (!meter) return
    const scope = meter.querySelector(".storage-scope")
    const info = meter.querySelector(".storage-info")
    const details = meter.querySelector("dl")
    const values = details.querySelectorAll("dd")
    meter.classList.toggle("empty", !totals?.full)
    details.hidden = !totals
    const label = count ? "Tab files · " + count + (count === 1 ? " branch" : " branches") : "Tab storage"
    if (scope.textContent !== label) scope.textContent = label
    if (!totals) {
      info.textContent = count ? "Some file sizes are missing or too large to count reliably." : idle
      values.forEach(value => value.textContent = "")
      meter.style.removeProperty("--used")
      return
    }
    const { full, used, shared, private: single, saved, opaque } = totals
    meter.style.setProperty("--used", (full ? used * 100 / full : 0) + "%")
    const note = "Compare all branches of this project with separate full copies. Shared versions count once." +
      (opaque ? " Unmatched local files count separately. Forks reuse them without reading them." : "")
    if (info.textContent !== note) info.textContent = note
    const amounts = [full, used, shared, single, saved]
    amounts.forEach((n, i) => {
      const value = n.toLocaleString("en-US") + " B"
      if (values[i].textContent !== value) values[i].textContent = value
    })
  }
}
