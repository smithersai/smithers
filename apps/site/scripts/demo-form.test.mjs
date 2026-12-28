import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { runInNewContext } from "node:vm"
import { demoRequestSchema } from "../../bug-worker/src/demoRequestSchema.ts"

const page = readFileSync(new URL("../src/pages/demo/index.astro", import.meta.url), "utf8")
const script = page.match(/<script define:vars=\{\{ endpoint \}\}>([\s\S]*?)<\/script>/)[1]
const attribute = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
/** The form's fields as the page declares them. */
const fields = [...page.matchAll(/<(?:input|textarea)\b[^>]*>/g)].map(([tag]) => ({
  name: attribute(tag, "name"),
  required: /\srequired\b/.test(tag),
  maxLength: Number(attribute(tag, "maxlength")),
  pattern: attribute(tag, "pattern")
}))

let submissions = 0
const RECEIPT = "01kabcdefghjkmnpqrstvwxyz0"
/** The intake's receipt for a stored request. */
const stored = () => ({ ok: true, status: 201, json: async () => ({ id: RECEIPT }) })

const trimmed = (values) => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value.trim()]))

function mount(t, fetch, timeoutName = "TimeoutError") {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const values = { firstName: " Jane ", lastName: "Smith", workEmail: "jane@example.com", message: "A demo, please" }
  const classes = new Set()
  const status = { textContent: "", classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) } }
  const label = { textContent: "Continue" }
  const button = { disabled: false, querySelector: () => label }
  const thanks = { hidden: true }
  const listeners = new Map()
  const form = {
    hidden: false,
    values,
    // What a browser enforces when it validates the page's own attributes.
    reportValidity: () => fields.every(({ name, required, pattern }) =>
      values[name] === "" ? !required : pattern === undefined || new RegExp(`^(?:${pattern})$`, "v").test(values[name])),
    querySelector: (selector) => selector === "[data-status]" ? status : button,
    querySelectorAll: () => fields.map(({ name }) => ({ get value() { return values[name] }, set value(value) { values[name] = value } })),
    addEventListener: (name, handler) => listeners.set(name, handler)
  }
  runInNewContext(script, {
    document: { querySelector: (selector) => selector === "#demo-form" ? form : thanks },
    FormData: class { constructor(form) { return Object.entries(form.values) } },
    endpoint: "https://intake.example.test/api/demo-requests",
    fetch,
    crypto: { randomUUID: () => `submission-${++submissions}-0000-0000-000000000000` },
    AbortSignal: {
      // Native AbortSignal.timeout uses an internal clock; bind it to the test clock.
      timeout(ms) {
        const controller = new AbortController()
        setTimeout(() => controller.abort(new DOMException("Timed out", timeoutName)), ms)
        return controller.signal
      }
    }
  })
  return { form, thanks, button, label, status, classes, edit: (field, value, event = "input") => { values[field] = value; listeners.get(event)() }, submit: () => listeners.get("submit")({ preventDefault() {} }) }
}

for (const timeoutName of ["TimeoutError", "AbortError"]) {
  test(`a stalled request restores retry controls and retains values on ${timeoutName}`, async (t) => {
    let requests = 0
    const ui = mount(t, (_url, { signal }) => {
      if (++requests > 1) return Promise.resolve(stored())
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
      })
    }, timeoutName)
    const entered = trimmed(ui.form.values)
    const pending = ui.submit()
    assert.equal(ui.button.disabled, true)
    assert.equal(ui.label.textContent, "Sending…")
    t.mock.timers.tick(19_999)
    await setImmediate()
    assert.equal(ui.button.disabled, true)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(ui.button.disabled, false)
    assert.equal(ui.label.textContent, "Continue")
    assert.match(ui.status.textContent, /timed out.*try again/i)
    assert.equal(ui.classes.has("error"), true)
    assert.equal(ui.form.hidden, false)
    assert.equal(ui.thanks.hidden, true)
    assert.deepEqual(ui.form.values, entered)
    await pending
    await ui.submit()
    assert.equal(requests, 2)
    assert.equal(ui.form.hidden, true)
    assert.equal(ui.thanks.hidden, false)
    assert.equal(ui.status.textContent, "")
    assert.equal(ui.classes.has("error"), false)
  })
}

test("successful submission sends trimmed values and restores controls", async (t) => {
  let request
  const ui = mount(t, async (url, options) => { request = { url, options }; return stored() })
  await ui.submit()
  assert.equal(request.url, "https://intake.example.test/api/demo-requests")
  assert.equal(request.options.method, "POST")
  assert.deepEqual(Object.keys(request.options.headers), ["content-type"])
  assert.equal(request.options.headers["content-type"], "application/json")
  const { submissionId, ...sent } = JSON.parse(request.options.body)
  assert.deepEqual(sent, { ...ui.form.values, firstName: "Jane" })
  assert.match(submissionId, /^[A-Za-z0-9_-]{16,128}$/)
  assert.equal(ui.form.hidden, true)
  assert.equal(ui.thanks.hidden, false)
  assert.equal(ui.button.disabled, false)
  assert.equal(ui.label.textContent, "Continue")
})

for (const failure of ["network", "http"]) {
  test(`${failure} failure restores controls and retains values`, async (t) => {
    const ui = mount(t, async () => {
      if (failure === "network") throw new TypeError("Failed to fetch")
      return { ok: false, status: 503 }
    })
    const entered = trimmed(ui.form.values)
    await ui.submit()
    assert.equal(ui.button.disabled, false)
    assert.equal(ui.label.textContent, "Continue")
    assert.match(ui.status.textContent, /Something went wrong/)
    assert.equal(ui.classes.has("error"), true)
    assert.equal(ui.form.hidden, false)
    assert.equal(ui.thanks.hidden, true)
    assert.deepEqual(ui.form.values, entered)
  })
}

for (const [name, answer] of [
  ["a 200 HTML page", { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <") } }],
  ["a 201 without a receipt", { ok: true, status: 201, json: async () => ({}) }],
  ["a 201 with a malformed receipt", { ok: true, status: 201, json: async () => ({ id: "<b>x</b>" }) }]
]) {
  test(`${name} is not a stored request: the form stays and says so`, async (t) => {
    const ui = mount(t, async () => answer)
    const entered = trimmed(ui.form.values)
    await ui.submit()
    assert.match(ui.status.textContent, /Something went wrong/)
    assert.equal(ui.form.hidden, false)
    assert.equal(ui.thanks.hidden, true)
    assert.deepEqual(ui.form.values, entered)
  })
}

for (const [status, message] of [
  [400, /not accepted\. Check your entries, or email/],
  [413, /not accepted\. Check your entries, or email/],
  [429, /Too many requests\. Try again in an hour, or email/],
  [409, /Something went wrong/],
  [503, /Something went wrong/]
]) {
  test(`an intake answer of ${status} says what to do next`, async (t) => {
    const ui = mount(t, async () => ({ ok: false, status }))
    await ui.submit()
    assert.match(ui.status.textContent, message)
    assert.match(ui.status.textContent, /will@smithers\.sh\.$/)
    assert.equal(ui.classes.has("error"), true)
    assert.equal(ui.form.hidden, false)
    assert.equal(ui.button.disabled, false)
  })
}

for (const [field, value] of [
  ["firstName", "   "], ["lastName", "\t"], ["message", " \n "], ["workEmail", " "], ["workEmail", "jane@localhost"]
]) {
  test(`${field} ${JSON.stringify(value)}, which the intake refuses, never leaves the page`, async (t) => {
    let requests = 0
    const ui = mount(t, async () => { requests++; return stored() })
    ui.form.values[field] = value
    assert.equal(demoRequestSchema.safeParse(ui.form.values).success, false)
    await ui.submit()
    assert.equal(requests, 0)
    assert.equal(ui.form.hidden, false)
    assert.equal(ui.button.disabled, false)
    assert.equal(ui.label.textContent, "Continue")
  })
}

test("each field stops at the longest entry the intake accepts", () => {
  const request = { firstName: "Jane", lastName: "Smith", workEmail: "jane@example.com", message: "A demo, please" }
  const entry = (name, length) => name === "workEmail" ? "@example.com".padStart(length, "j") : "a".repeat(length)
  assert.deepEqual(fields.map(({ name }) => name), Object.keys(demoRequestSchema.shape))
  for (const { name, maxLength } of fields) {
    assert.equal(demoRequestSchema.safeParse({ ...request, [name]: entry(name, maxLength) }).success, true, name)
    assert.equal(demoRequestSchema.safeParse({ ...request, [name]: entry(name, maxLength + 1) }).success, false, name)
  }
})

test("a visitor without JavaScript gets an address, and every visitor a link to the privacy policy", () => {
  const form = page.match(/<form\b[\s\S]*?<\/form>/)[0]
  assert.match(form, /<noscript>[^]*will@smithers\.sh[^]*<\/noscript>/)
  assert.match(form, /<a href="\/privacy\/">/)
})

test("a retry after a lost response resends the same submission id and accepts the original receipt", async (t) => {
  const bodies = []
  const ui = mount(t, async (_url, options) => {
    bodies.push(JSON.parse(options.body))
    // The first write committed, but its response was lost.
    if (bodies.length === 1) throw new TypeError("Failed to fetch")
    return stored()
  })
  await ui.submit()
  assert.equal(ui.form.hidden, false)
  await ui.submit()
  assert.equal(bodies.length, 2)
  assert.equal(bodies[1].submissionId, bodies[0].submissionId)
  assert.equal(ui.form.hidden, true)
  assert.equal(ui.thanks.hidden, false)
})

test("editing any field after a failed submission rotates its ID", async (t) => {
  const bodies = []
  const ui = mount(t, async (_url, { body }) => {
    bodies.push(JSON.parse(body))
    throw new TypeError("response lost")
  })
  await ui.submit()
  for (const [field, value] of Object.entries(ui.form.values)) {
    ui.edit(field, "new" + value, field === "workEmail" ? "change" : "input")
    await ui.submit()
    assert.equal(bodies.at(-1)[field], ("new" + value).trim())
  }
  // Some autofill tools update values without notifying the form.
  ui.form.values.message = "Autofilled"
  await ui.submit()
  assert.equal(new Set(bodies.map(({ submissionId }) => submissionId)).size, bodies.length)
})

test("a receipt for an in-flight submission leaves later edits on screen", async (t) => {
  let finish
  const ui = mount(t, () => new Promise((resolve) => { finish = resolve }))
  const pending = ui.submit()
  ui.edit("message", "Follow-up")
  finish(stored())
  await pending
  assert.equal(ui.form.hidden, false)
  assert.equal(ui.thanks.hidden, true)
  assert.equal(ui.button.disabled, false)
})

test("the pitch beside the form explains the call and what to bring", () => {
  const pitch = page.match(/<section class="pitch">([\s\S]*?)<\/section>/)?.[1]
  assert.ok(pitch)
  assert.match(pitch, /In 30 minutes/)
  assert.match(pitch, /current stack and flow/)
  assert.match(pitch, /one candidate flow or one repository with slow CI/)
  assert.match(pitch, /5-day measured CI replay or a flow pilot/)
  assert.match(pitch, /Bring a repo link or flow config/)
})
