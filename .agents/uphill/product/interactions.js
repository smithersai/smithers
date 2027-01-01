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
const signed = (value, label) => (value > 0 ? "+" : value < 0 ? "−" : "") + label
function requireMatch(ok, reason = "Choose an unedited Smithers JSON export.") {
  if (!ok) throw new Error("Incompatible report. " + reason)
}

function previousValue(metric) {
  const { value, unit } = metric
  const divisor = unit !== "ns" ? 1 : value >= 1e9 ? 1e9 : 1e6
  const label = unit !== "ns" ? unit : divisor === 1e9 ? "s" : "ms"
  const n = value / divisor
  return Number(n.toFixed(n < 1 ? 3 : 2)) + (label === "%" ? "%" : " " + label)
}

function changes(previous) {
  requireMatch(previous?.version === current.version, "Use a v" + current.version + " JSON export.")
  requireMatch(previous.environment === current.environment, "Platform or runtime differs.")
  requireMatch(previous.workload === current.workload, "Hardware, fixtures or scoring differ.")
  requireMatch(typeof previous.commit === "string" && /^[0-9a-f]{40}$/.test(previous.commit) && typeof previous.busy === "boolean")
  const categories = previous.report?.categories
  requireMatch(Array.isArray(categories) && categories.length === gauges.length)
  const find = (items, key) => items.find(item => item?.name === key)
  const values = new Map()
  const scores = new Map()
  const counts = { improved: 0, regressed: 0, uncertain: 0, unchanged: 0 }
  for (const group of current.report.categories) {
    const prior = find(categories, group.name)
    requireMatch(Array.isArray(prior?.metrics) && prior.metrics.length === group.metrics.length)
    requireMatch(prior.metrics.every(m => Number.isInteger(m?.score) && m.score >= 0 && m.score <= 100))
    const mean = prior.metrics.reduce((sum, m) => sum + m.score, 0) / group.metrics.length
    const rounded = mean === 100 ? 100 : Math.min(99, Math.round(mean))
    requireMatch(prior.score === rounded, "Category scores do not match the metrics.")
    const change = group.score - prior.score
    let uncertain = false
    for (const b of group.metrics) {
      const a = find(prior.metrics, b.name)
      requireMatch(a && a.unit === b.unit && a.target === b.target && a.better === b.better,
        "Metric definitions or targets differ.")
      requireMatch(Number.isFinite(a.value) && (a.unit === "%" ? a.value >= 0 && a.value <= 100 : a.value > 0))
      requireMatch(typeof a.variable === "boolean" && Array.isArray(a.samples) && a.samples.length === b.samples.length)
      if (a.samples.length) {
        requireMatch(a.samples.every(n => Number.isFinite(n) && n > 0))
        requireMatch([...a.samples].sort((x, y) => x - y)[1] === a.value, "Warm runs do not match the measured value.")
      }
      const delta = b.value - a.value
      const percent = b.unit === "%" ? delta : delta * 100 / a.value
      requireMatch(Number.isFinite(percent))
      const spread = a.variable || b.variable || (a.samples.length && Math.max(...a.samples) > 1.5 * Math.min(...a.samples))
      const load = b.unit === "ns" && b.samples.length && (current.busy || previous.busy)
      const reason = spread ? "High spread" : load ? "High host load" : ""
      const better = b.better === "higher" ? delta > 0 : delta < 0
      const kind = delta === 0 ? "unchanged" : reason ? "uncertain" : better ? "improved" : "regressed"
      counts[kind]++
      if (reason) uncertain = true
      const magnitude = Math.abs(percent)
      const label = (magnitude < 0.05 ? "<0.1" : magnitude.toFixed(1)) + (b.unit === "%" ? " pp" : "%")
      const text = delta === 0 ? "Unchanged" : signed(percent, label) + " · " + kind
      const band = kind === "improved" ? "good" : kind === "regressed" ? "poor" : "same"
      const note = "Previous " + previousValue(a) + (reason ? " · " + reason + ". Repeat before drawing conclusions." : "")
      values.set(group.name + "/" + b.name, { text, band, note })
    }
    scores.set(group.name, {
      text: signed(change, Math.abs(change) + (Math.abs(change) === 1 ? " pt" : " pts")),
      band: uncertain || !change ? "same" : change > 0 ? "good" : "poor"
    })
  }
  return { values, scores, counts }
}

const upload = byId("upload")
const message = byId("message")
let savedView
function clearComparison() {
  for (const row of rows) {
    const cell = row.querySelector(".delta")
    cell.textContent = ""
    delete cell.dataset.band
    const note = row.querySelector(".comparison")
    note.hidden = true
    note.textContent = ""
  }
  for (const button of gauges) button.querySelector(".change")?.remove()
  if (savedView) {
    gaps = savedView.gaps
    selected = savedView.selected
    savedView = undefined
    filter()
  }
  message.replaceChildren()
  delete message.dataset.error
}
function showComparison(data) {
  const { values, scores, counts } = changes(data)
  for (const row of rows) {
    const result = values.get(row.dataset.group + "/" + row.dataset.key)
    const cell = row.querySelector(".delta")
    cell.textContent = result.text
    cell.dataset.band = result.band
    const note = row.querySelector(".comparison")
    note.textContent = result.note
    note.hidden = false
  }
  for (const button of gauges) {
    const change = scores.get(button.dataset.category)
    const badge = document.createElement("span")
    badge.className = "change"
    badge.dataset.band = change.band
    badge.textContent = change.text
    button.append(badge)
  }
  savedView = { gaps, selected }
  gaps = false
  selected = null
  filter()
  message.textContent = ["Measured values vs " + data.commit.slice(0, 8),
    ...Object.entries(counts).filter(([, n]) => n).map(([label, n]) => n + " " + label),
    ...(data.busy ? ["High load in previous run"] : [])].join(" · ")
}
byId("compare").onclick = () => upload.click()
upload.onchange = async () => {
  const file = upload.files[0]
  if (!file) return
  upload.value = ""
  clearComparison()
  byId("compare").disabled = true
  try {
    requireMatch(file.size <= 1000000, "Choose an export under 1 MB.")
    showComparison(JSON.parse(await file.text()))
  } catch (error) {
    clearComparison()
    message.dataset.error = ""
    message.textContent = error.message?.startsWith("Incompatible report.") ? error.message :
      "Incompatible report. Choose a readable Smithers JSON export."
  } finally {
    byId("compare").disabled = false
  }
  const clear = document.createElement("button")
  clear.textContent = "Clear"
  clear.onclick = () => { clearComparison(); byId("compare").focus() }
  message.append(clear)
}
