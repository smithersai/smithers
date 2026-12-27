const byId = id => document.getElementById(id)
const gauges = [...document.querySelectorAll(".gauge")]
const rows = [...document.querySelectorAll("details")]
let selected = null
let gaps = byId("gaps").ariaPressed === "true"
function filter() {
  const matches = rows.filter(row => !selected || row.dataset.group === selected)
  const below = matches.filter(row => row.dataset.gap === "true")
  for (const button of gauges) button.ariaPressed = String(button.dataset.category === selected)
  byId("gaps").ariaPressed = String(gaps)
  byId("all").ariaPressed = String(!gaps)
  byId("all").querySelector("span").textContent = matches.length
  byId("gaps").querySelector("span").textContent = below.length
  byId("selection").textContent = document.querySelector('.gauge[aria-pressed="true"] strong')?.textContent || "Metrics"
  byId("reset").hidden = !selected
  byId("empty").hidden = !gaps || below.length > 0
  for (const row of rows) row.hidden = !(gaps ? below : matches).includes(row)
}
for (const button of gauges) button.onclick = () => {
  selected = selected === button.dataset.category ? null : button.dataset.category
  if (selected) gaps = false
  filter()
}
byId("reset").onclick = () => { selected = null; filter(); gauges[0].focus() }
byId("all").onclick = () => { gaps = false; filter() }
byId("gaps").onclick = () => { gaps = true; filter() }
byId("help").onclick = () => byId("about").closest("dialog").showModal()
byId("close").onclick = () => document.querySelector("dialog").close()

const current = JSON.parse(decodeURIComponent(document.querySelector("[download]").href.split(",")[1]))
function changes(previous) {
  if (previous.version !== current.version || previous.workload !== current.workload || previous.environment !== current.environment ||
    !/^[0-9a-f]{40}$/.test(previous.commit) || previous.report.categories.length !== gauges.length)
    throw Error()
  return rows.map(row => {
    const find = data => data.report.categories.find(c => c.name === row.dataset.group)
      .metrics.find(m => m.name === row.dataset.key)
    const a = find(previous)
    const b = find(current)
    if (a.unit !== b.unit || a.target !== b.target || a.better !== b.better ||
      !Number.isFinite(a.value) || a.value < 0 || (a.unit === "%" ? a.value > 100 : !a.value)) throw Error()
    const delta = b.value - a.value
    const percent = b.unit === "%" ? delta : delta * 100 / a.value
    if (!Number.isFinite(percent)) throw Error()
    const text = percent === 0 ? "Unchanged" : (percent > 0 ? "+" : "−") +
      (Math.abs(percent) < 0.05 ? "<0.1" : Math.abs(percent).toFixed(1)) + (b.unit === "%" ? " pp" : "%")
    if (a.variable || b.variable || (b.samples.length && (current.busy || previous.busy))) return { text, band: "same" }
    const better = b.better === "higher" ? delta > 0 : delta < 0
    return { text, band: delta === 0 ? "same" : better ? "good" : "poor" }
  })
}
const upload = byId("upload")
const message = byId("message")
function clearComparison() {
  for (const row of rows) row.querySelector(".delta").textContent = ""
  message.replaceChildren()
}
byId("compare").onclick = () => upload.click()
upload.onchange = async () => {
  const file = upload.files[0]
  if (!file) return
  upload.value = ""
  clearComparison()
  byId("compare").disabled = true
  try {
    if (file.size > 1000000) throw Error()
    const data = JSON.parse(await file.text())
    const values = changes(data)
    values.forEach(({ text, band }, i) => {
      const cell = rows[i].querySelector(".delta")
      cell.textContent = text
      cell.dataset.band = band
    })
    gaps = false
    filter()
    message.textContent = "Measured values vs " + data.commit.slice(0, 8) + (data.busy ? " · High load in previous run" : "")
  } catch {
    message.textContent = "Incompatible report. Use a v2 export with matching hardware, runtime, fixtures and targets."
  } finally {
    byId("compare").disabled = false
  }
  const clear = document.createElement("button")
  clear.textContent = "Clear"
  clear.onclick = () => { clearComparison(); byId("compare").focus() }
  message.append(clear)
}
