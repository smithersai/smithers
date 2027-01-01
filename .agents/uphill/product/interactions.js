const byId = id => document.getElementById(id)
const gauges = [...document.querySelectorAll(".gauge")]
const rows = [...document.querySelectorAll("details")]
let selected = null
let mode = byId("gaps").ariaPressed === "true" ? "gaps" : "all"
const modes = ["all", "gaps", "regressions"]
function filter() {
  const matches = rows.filter(row => !selected || row.dataset.group === selected)
  const groups = {
    all: matches,
    gaps: matches.filter(row => row.dataset.gap === "true"),
    regressions: matches.filter(row => row.dataset.change === "regressed")
  }
  for (const button of gauges) button.ariaPressed = String(button.dataset.category === selected)
  for (const key of modes) {
    byId(key).ariaPressed = String(mode === key)
    byId(key).querySelector("span").textContent = groups[key].length
  }
  byId("selection").textContent = document.querySelector('.gauge[aria-pressed="true"] strong')?.textContent || "Metrics"
  byId("reset").hidden = !selected
  byId("empty").hidden = groups[mode].length > 0
  byId("empty").textContent = mode === "regressions"
    ? "No regressions in this view. Check All metrics for uncertain changes."
    : "All targets met in this view."
  for (const row of rows) row.hidden = !groups[mode].includes(row)
}
for (const button of gauges) button.onclick = () => {
  selected = selected === button.dataset.category ? null : button.dataset.category
  filter()
}
byId("reset").onclick = () => { selected = null; filter(); gauges[0].focus() }
for (const key of modes) byId(key).onclick = () => { mode = key; filter() }
byId("help").onclick = () => byId("about").closest("dialog").showModal()
byId("close").onclick = () => document.querySelector("dialog").close()

const current = JSON.parse(decodeURIComponent(document.querySelector("[download]").href.split(",")[1]))
const signed = (value, label) => (value > 0 ? "+" : value < 0 ? "−" : "") + label
function requireMatch(ok, reason = "Choose an unedited Smithers JSON export.") {
  if (!ok) throw new Error("Incompatible report. " + reason)
}

function plausibleScore({ value, unit, better, target, score, samples }) {
  const points = n => {
    const ratio = better === "higher" ? n / target : target / n
    return ratio >= 1 ? 100 : Math.min(99, Math.round(100 * ratio))
  }
  // The fixed case counts, 64-step counters and millisecond CI replay
  // cannot cross a scoring boundary at export precision. Only sampled
  // timings can lose a fraction of a nanosecond after scoring.
  if (unit !== "ns" || !samples.length) return score === points(value)
  return score >= points(value + 0.5) && score <= points(Math.max(0, value - 0.5))
}

function exactValue(metric) {
  const { value, unit } = metric
  if (unit === "ns") return value >= 1e9 ? value / 1e9 + " s" : value / 1e6 + " ms"
  return value + (unit === "%" ? "%" : unit === "transactions/step" ? " tx/step" : " " + unit)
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
      requireMatch(plausibleScore(a), "A metric score does not match its measurement.")
      const delta = b.value - a.value
      const percent = b.unit === "%" ? delta : delta * 100 / a.value
      requireMatch(Number.isFinite(percent))
      const spread = a.variable || b.variable || (a.samples.length && Math.max(...a.samples) > 1.5 * Math.min(...a.samples))
      const load = b.unit === "ns" && b.samples.length && (current.busy || previous.busy)
      const roundedAway = delta === 0 && a.score !== b.score
      const reason = roundedAway ? "Scores differ below export precision" : spread ? "High spread" : load ? "High host load" : ""
      const better = b.better === "higher" ? delta > 0 : delta < 0
      const kind = delta === 0 && !roundedAway ? "unchanged" : reason ? "uncertain" : better ? "improved" : "regressed"
      counts[kind]++
      if (reason && a.score !== b.score) uncertain = true
      const magnitude = Math.abs(percent)
      const label = (magnitude < 0.05 ? "<0.1" : magnitude.toFixed(1)) + (b.unit === "%" ? " pp" : "%")
      const text = roundedAway ? "Below precision · uncertain" : delta === 0 ? "Unchanged" : signed(percent, label) + " · " + kind
      const band = kind === "improved" ? "good" : kind === "regressed" ? "poor" : "same"
      const note = "Previous " + exactValue(a) + (delta ? " · Current " + exactValue(b) : "") +
        (reason ? " · " + reason + ". Repeat before drawing conclusions." : "")
      values.set(group.name + "/" + b.name, { text, band, note, kind })
    }
    scores.set(group.name, {
      text: signed(change, Math.abs(change) + (Math.abs(change) === 1 ? " pt" : " pts")) +
        (uncertain && change ? " · uncertain" : ""),
      band: uncertain || !change ? "same" : change > 0 ? "good" : "poor"
    })
  }
  return { values, scores, counts }
}

const upload = byId("upload")
const message = byId("message")
let savedView
function clearComparison() {
  byId("regressions").hidden = true
  for (const row of rows) {
    delete row.dataset.change
    const cell = row.querySelector(".delta")
    cell.textContent = ""
    delete cell.dataset.band
    const note = row.querySelector(".comparison")
    note.hidden = true
    note.textContent = ""
  }
  for (const button of gauges) button.querySelector(".change")?.remove()
  if (savedView) {
    mode = savedView.mode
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
    row.dataset.change = result.kind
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
  savedView = { mode, selected }
  byId("regressions").hidden = false
  mode = "all"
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
