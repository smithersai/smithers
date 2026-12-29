import * as ChangeRecord from "@smthrs/agent/ChangeRecord"

// The download and the browser run the same small, deliberately bounded exercise.
// The input is one row of three fields. There are no embedded commas or newlines.
const cases = String.raw`
const header = ["Name", "Note", "Seats"]
const empty = { row: 'Ada,"",7', expected: ["Ada", "", "7"] }
const quotes = { row: 'Eli,"Say ""hi""",4', expected: ["Eli", 'Say "hi"', "4"] }

`
const fixture = cases + String.raw`
const unescapeQuotes = field => field.replaceAll('""', '"')

function parse(row, revision) {
  const fields = row.split(",").map(field => field.replace(/^"|"$/g, ""))
  if (revision === 0) return fields.filter(Boolean)
  if (revision === 1) return fields
  return fields.map(unescapeQuotes)
}

function verify(example, revision) {
  const actual = parse(example.row, revision)
  return actual.length === example.expected.length &&
    actual.every((value, index) => value === example.expected[index])
}
function checkHeader() {
  return header.join(",") === "Name,Note,Seats"
}
`

const imports = `import test from "node:test"
import assert from "node:assert/strict"`

// A new file, separate from the answer and independent of the editable row.
export const practice = `${imports}
${cases}
// Run node --test repair.test.mjs. Edit only parse, then run the same command.
// Each row has three columns. Fields may contain doubled quotes but no commas or newlines.
function parse(row) {
  const fields = row.split(",").map(field => field.replace(/^"|"$/g, ""))
  return fields.filter(Boolean)
}

test("Column order", () => assert.deepEqual(header, ["Name", "Note", "Seats"]))
test("Empty field", () => assert.deepEqual(parse(empty.row), empty.expected))
test("Doubled quotes", () => assert.deepEqual(parse(quotes.row), quotes.expected))
`

export const download = `${imports}
${fixture}
const revision = Number(process.env.REVISION ?? 2)
assert.ok([0, 1, 2].includes(revision))
test("Column order", () => assert.ok(checkHeader()))
for (const example of [empty, quotes]) {
  test(example.row, () => assert.deepEqual(parse(example.row, revision), example.expected))
}
`

// Every possible input to the two fixed checks is known at build time. Generate
// their transition table with the SDK. The actual exit comes from the browser.
// Custom rows are a separate preview and never affect these tests.
const evidence = (exitCode: number) => {
  const before = { implementation: "single-row/1", environment: "js/1", inputs: { suite: "empty" } }
  const after = { ...before, inputs: { suite: "empty+quotes" } }
  const attempt = { started: before, finished: before, exitCode }
  return {
    current: ChangeRecord.evaluate(attempt, before),
    stale: ChangeRecord.evaluate(attempt, after),
    reused: ChangeRecord.evaluate({ ...attempt, reused: true }, before)
  }
}

export const browser = fixture + "\nconst states = " + JSON.stringify([evidence(0), evidence(1)]) + "\n" + String.raw`
const el = id => document.getElementById(id)
const set = (id, content) => { el(id).textContent = content }
const row = el("row")
const primary = el("advance")
const headersPass = checkHeader()
const steps = [
  ["01", 'Keep empty fields', "return fields.filter(Boolean)", "return fields", "Apply fix", empty],
  ["02", 'Empty fields preserved', "return fields.filter(Boolean)", "return fields", "Add a test", empty],
  ["03", 'Handle escaped quotes', "return fields", "return fields.map(unescapeQuotes)", "Apply fix", quotes],
  ["04", 'Both cases pass', "return fields", "return fields.map(unescapeQuotes)", "Start over", quotes]
]
let step = 0
let manual = false
const revision = () => Math.floor((step + 1) / 2)
function preview() {
  const values = parse(row.value, revision())
  const expected = steps[step][5].expected
  const valid = row.value === steps[step][5].row
  for (let i = 0; i < 3; i++) {
    const target = el("value" + i)
    target.textContent = values[i] === undefined ? "Missing" : values[i] === "" ? "Empty" : values[i]
    target.title = target.textContent
    target.className = values[i] === undefined || (valid && expected[i] !== values[i])
      ? "wrong" : values[i] === "" ? "blank" : ""
  }
  el("previewHint").classList.toggle("sr", !manual)
  set("previewHint", values.length > 3 ? "Showing the first three fields" :
    manual ? "Your row · sample tests stay fixed" : "Edit the row to try your own values")
}
function badge(id, verdict) {
  set(id, verdict.status)
  el(id).dataset.state = verdict.status
  el(id).title = verdict.reason
}
function render() {
  const [number, task, removed, added, label, sample] = steps[step]
  set("step", number + " / 04")
  set("task", task)
  set("removed", removed)
  set("added", added)
  set("actionLabel", label)
  set("revision", "r" + revision())
  set("patch", step % 2 ? "Applied" : "Proposed")
  el("back").disabled = step === 0
  if (!manual) row.value = sample.row
  preview()
  const ok = verify(empty, revision())
  const quoteOK = step < 2 || verify(quotes, revision())
  const result = states[ok && quoteOK ? 0 : 1].current
  const schema = states[headersPass ? 0 : 1]
  badge("headerState", step && headersPass ? schema.reused : schema.current)
  badge("testState", result)
  set("tests", step < 2 ? "Empty field" : "Empty field + quotes")
  set("detail", step === 2 ? "Test suite changed. The earlier pass is " + states[0].stale.status + "." :
    !ok ? "The seat count moved into Note." : !quoteOK ? "The quote was doubled." :
    step === 1 ? "The columns line up. Try adding a test for quotes." : "Both tests passed. The header stayed the same.")
  set("live", task + ". Parser check " + result.status + ". " + el("detail").textContent)
}
primary.addEventListener("click", () => {
  step = (step + 1) % steps.length
  if (step === 0) manual = false
  render()
})
el("back").addEventListener("click", () => { if (step) step--; render() })
row.addEventListener("input", () => { manual = true; preview() })
el("restore").addEventListener("click", () => {
  manual = false
  row.value = steps[step][5].row
  preview()
  row.focus()
})
for (const button of document.querySelectorAll("[data-target]")) {
  const command = el(button.dataset.target)
  // Keep flags and package versions together when the command wraps.
  for (const [index, word] of command.textContent.split(" ").entries()) {
    if (index === 0) command.replaceChildren()
    else command.append(" ")
    const token = document.createElement("span")
    token.textContent = word
    command.append(token)
  }
  button.addEventListener("click", async () => {
    const status = el(button.getAttribute("aria-describedby"))
    try {
      await navigator.clipboard.writeText(command.textContent)
      button.dataset.copied = "true"
      status.textContent = "Copied to clipboard"
      setTimeout(() => { delete button.dataset.copied; status.textContent = "" }, 2000)
    } catch {
      const selection = window.getSelection()
      selection.selectAllChildren(command)
      status.textContent = "Selected. Copy it with your keyboard."
    }
  })
}
document.querySelector('a[href="#terminal"]').addEventListener("click", () => el("terminal").click())
for (const kind of ["terminal", "sdk"]) {
  el(kind).addEventListener("click", () => {
    for (const key of ["terminal", "sdk"]) {
      el(key).setAttribute("aria-pressed", String(key === kind))
      el(key + "Panel").hidden = key !== kind
    }
  })
}
el("theme").addEventListener("click", () => {
  const dark = getComputedStyle(document.documentElement).colorScheme === "dark"
  document.documentElement.dataset.theme = dark ? "light" : "dark"
})
render()
`
