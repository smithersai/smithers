import {
  fail,
  text,
  integer,
  list,
  correction,
  eventSchema,
  safe,
  read,
  fields,
  string,
  number,
  human,
  token,
  live,
  run,
  control,
  blocked,
  intent,
  projection,
  compare,
  catchup,
  snapshot,
  parse
} from "./steering-model.mjs"

export async function apply(state, command, ctx) {
  const s = read(state),
    c = safe(command)
  fields(
    c,
    [],
    Object.keys(c ?? {}).filter((k) => k !== "op")
  )
  string(c.op, "operation", 40)
  let result,
    proposal,
    feedback = "Saved"
  switch (c.op) {
    case "inspect":
      fields(c)
      result = snapshot(s, ctx)
      break
    case "focus": {
      fields(c, ["run", "rule", "path", "question"], ["epoch", "explanation"])
      control(s, c, ctx)
      const selected = run(ctx, c.run)
      const rule = string(c.rule, "rule", 80, true),
        path = string(c.path, "path", 500, true)
      if (rule && !Object.hasOwn(ctx.core.contracts[ctx.id], rule)) fail("Unknown rule")
      if (path && !selected.digests.flat().some((f) => f.path === path)) fail("Choose an output recorded in this run")
      Object.assign(s.focus, {
        run: selected.key,
        rule,
        path,
        question: string(c.question, "question", 2000, true),
        explanation: string(Object.hasOwn(c, "explanation") ? c.explanation : "", "explanation", 2000, true)
      })
      break
    }
    case "handoff":
      fields(c, ["agent", "task"])
      human(ctx)
      if (s.messages.some((m) => m.status === "queued") && c.task !== s.task) fail("Deliver queued messages before changing tasks")
      s.task = string(c.task, "task", 160)
      s.focus.agent = string(c.agent, "agent", 100)
      s.focus.epoch = token(ctx)
      if (s.teach) {
        s.teach.owner = "learner"
        s.teach.token = token(ctx)
      }
      result = snapshot(s, ctx)
      feedback = "Handoff ready"
      break
    case "confirm":
      fields(c, ["text"])
      human(ctx)
      s.focus.confirmed = string(c.text, "confirmed action", 1000)
      break
    case "pin":
      fields(c, ["run"])
      human(ctx)
      s.pinned = run(ctx, c.run).key
      result = compare(ctx, s.pinned)
      break
    case "compare":
      fields(c)
      result = compare(ctx, s.pinned)
      break
    case "message":
    case "correct":
    case "urgent": {
      const repair = c.op === "correct",
        urgent = c.op === "urgent"
      fields(c, repair ? ["key", "value", "reason"] : ["text"])
      if (repair || urgent) human(ctx)
      if (!s.task) fail("Choose a task with handoff first")
      if (s.messages.length >= 64) fail("Message limit reached; clear completed items")
      const change = repair ? intent(ctx, c) : null
      s.messages.push({
        id: token(ctx),
        task: s.task,
        kind: repair ? "correction" : urgent ? "decision" : "update",
        text: repair ? change.reason : string(c.text, "message", 2000),
        at: string(ctx.now, "time", 40),
        run: live(ctx),
        status: urgent ? "delivered" : "queued",
        delivery: urgent ? "immediate" : "boundary",
        correction: change
      })
      result = { id: token(ctx) }
      feedback = urgent ? "Decision required before writing" : "Queued for the next boundary"
      break
    }
    case "boundary": {
      fields(c, ["run"], ["epoch"])
      control(s, c, ctx)
      blocked(s)
      if (!live(ctx) || c.run !== live(ctx)) fail("Boundary must reference the latest recorded run")
      const delivered = s.messages.filter((m) => m.task === s.task && m.status === "queued")
      delivered.forEach((m) => {
        m.status = "delivered"
      })
      s.boundary = c.run
      result = { after: c.run, messages: delivered }
      feedback = delivered.length ? "Messages delivered once" : "No queued messages"
      break
    }
    case "propose": {
      fields(c, ["id"])
      human(ctx)
      blocked(s)
      const m = s.messages.find((m) => m.id === c.id && m.kind === "correction")
      if (!m || m.status !== "delivered" || m.task !== s.task || s.boundary !== live(ctx))
        fail("Deliver this correction at the current boundary first")
      proposal = intent(ctx, m.correction)
      m.status = "resolved"
      feedback = "Correction sent for verification and review"
      break
    }
    case "stop":
    case "resume":
      fields(c)
      human(ctx)
      s.stopped = c.op === "stop"
      s.focus.epoch = token(ctx)
      if (s.teach) {
        s.teach.owner = "learner"
        s.teach.token = token(ctx)
      }
      feedback = s.stopped ? "Stopped; control returned to you" : "Resumed"
      break
    case "checkpoint":
      fields(c, [], ["epoch"])
      control(s, c, ctx)
      blocked(s)
      result = { allowed: true, base: ctx.base, epoch: s.focus.epoch }
      break
    case "resolve": {
      fields(c, ["id", "text"])
      human(ctx)
      const m = s.messages.find((m) => m.id === c.id)
      if (!m || m.status === "queued") fail("Choose a delivered message")
      s.focus.confirmed = string(c.text, "resolution", 1000)
      m.status = "resolved"
      break
    }
    case "helperOpen": {
      fields(c, ["ids"], ["epoch"])
      control(s, c, ctx)
      const ids = parse(c.ids)
      if (!list(text(100), 32)(ids) || !ids.length || new Set(ids).size !== ids.length) fail("Choose 1–32 unique message IDs")
      if (
        ids.some(
          (id) =>
            !s.messages.some((m) => m.id === id && m.kind === "update" && m.status === "delivered") ||
            s.helpers.some((h) => h.ids.includes(id))
        )
      )
        fail("Choose delivered routine messages without an existing helper")
      if (s.helpers.length >= 16) fail("Helper limit reached; clear completed items")
      s.helpers.push({ id: token(ctx), ids, status: "open", result: "", source: "", request: "" })
      result = { id: token(ctx) }
      break
    }
    case "helperClose": {
      fields(c, ["id", "result", "source", "request"], ["epoch"])
      control(s, c, ctx)
      const h = s.helpers.find((h) => h.id === c.id && h.status === "open")
      if (!h) fail("Choose an open helper")
      Object.assign(h, {
        status: "closed",
        result: string(c.result, "summary", 3000),
        source: string(c.source, "source", 1000),
        request: string(c.request, "unresolved request", 1000, true)
      })
      h.ids.forEach((id) => {
        s.messages.find((m) => m.id === id).status = "resolved"
      })
      feedback = "Summary returned to the task"
      break
    }
    case "helperResolve": {
      fields(c, ["id", "text"])
      human(ctx)
      const h = s.helpers.find((h) => h.id === c.id && h.status === "closed" && h.request)
      if (!h) fail("Choose a helper with an unresolved request")
      s.focus.confirmed = string(c.text, "resolution", 1000)
      h.request = ""
      break
    }
    case "draft": {
      fields(c, ["id", "text"])
      human(ctx)
      const id = string(c.id, "draft ID", 100),
        value = string(c.text, "draft", 4000, true, false)
      const existing = s.drafts.find((d) => d.id === id)
      if (existing) existing.text = value
      else {
        if (s.drafts.length >= 16) fail("Draft limit reached")
        s.drafts.push({ id, text: value })
      }
      break
    }
    case "discard":
      fields(c, ["id"])
      human(ctx)
      if (!s.drafts.some((d) => d.id === c.id)) fail("Choose a saved draft")
      s.drafts = s.drafts.filter((d) => d.id !== c.id)
      feedback = "Draft discarded"
      break
    case "events": {
      fields(c, ["events"])
      const events = parse(c.events)
      if (!list(eventSchema, 128)(events)) fail("Invalid events; use id, seq, kind, text, run and draft")
      for (const e of events) {
        if (!e.id.trim() || !e.text.trim() || e.seq < 1) fail("Positive event sequence, ID and text are required")
        if (e.run) run(ctx, e.run)
        if (e.seq <= s.cursor) continue
        if (e.seq > s.cursor + 128) fail("Event window exceeded; reconnect from the acknowledged cursor")
        const previous = s.events.find((old) => old.id === e.id || old.seq === e.seq)
        if (previous && Object.keys(e).some((key) => previous[key] !== e[key])) fail("Conflicting event identity or sequence")
        if (!previous) s.events.push(structuredClone(e))
      }
      result = catchup(s)
      feedback = "Catch-up ready; drafts preserved"
      break
    }
    case "ack": {
      fields(c, ["through"])
      human(ctx)
      const through = number(c.through, "sequence")
      if (through < s.cursor || through > s.cursor + 128) fail("Invalid acknowledgement window")
      for (let seq = s.cursor + 1; seq <= through; seq++)
        if (!s.events.some((e) => e.seq === seq)) fail("Missing events; reconnect before acknowledging")
      s.events = s.events.filter((e) => e.seq > through)
      s.cursor = through
      break
    }
    case "teach": {
      fields(c, ["key", "value", "reason"])
      human(ctx)
      blocked(s)
      const change = intent(ctx, c)
      const current = ctx.core.settings(ctx.id, ctx.core.current(ctx.book))
      if (current[change.key] === change.value) fail("Choose a repair that changes the current rule")
      s.teach = {
        ...change,
        base: ctx.base,
        owner: "agent",
        token: token(ctx),
        step: 0,
        draft: JSON.stringify(current, null, 2),
        explanation: "",
        result: null
      }
      s.focus.rule = change.key
      feedback = "Practice opened; the accepted book stays separate"
      break
    }
    case "teachStep": {
      fields(c, ["token", "step", "draft", "explanation"])
      blocked(s)
      const t = s.teach
      if (!t || t.owner !== "agent" || c.token !== t.token || t.base !== ctx.base)
        fail("Teaching paused or control changed; read the current practice")
      const step = number(c.step, "step")
      if (step !== t.step + 1) fail("Stale or out-of-order teaching step")
      const draft = practice(c.draft, ctx, t)
      Object.assign(t, {
        step,
        draft: JSON.stringify(draft, null, 2),
        explanation: string(c.explanation, "explanation", 2000),
        result: null
      })
      break
    }
    case "takeover":
      fields(c)
      human(ctx)
      if (!s.teach) fail("Open a practice first")
      s.teach.owner = "learner"
      s.teach.token = token(ctx)
      feedback = "Practice paused; you have control"
      break
    case "practice": {
      fields(c, ["draft"])
      human(ctx)
      blocked(s)
      const t = s.teach
      if (!t || t.owner !== "learner" || t.base !== ctx.base) fail("Take over a practice on the current base first")
      const draft = practice(c.draft, ctx, t)
      if (draft[t.key] !== t.value) fail("Repair must set " + t.key + " to " + t.value)
      const fixture = { ...draft },
        sibling = Object.keys(fixture).find((key) => key !== t.key)
      if (!sibling) fail("No independent fixture is available")
      const max = ctx.core.contracts[ctx.id][sibling][2]
      fixture[sibling] = fixture[sibling] === max ? 1 : max
      if (ctx.id === "smithers")
        fixture[sibling] = sibling === "ceiling" ? Math.max(fixture[sibling], fixture.jobs) : Math.min(fixture[sibling], fixture.ceiling)
      if (fixture[sibling] === draft[sibling]) fail("No distinct valid fixture is available for this repair")
      const candidate = await ctx.core.verify(
        ctx.book,
        { op: "change", base: ctx.base, key: t.key, value: t.value, reason: t.reason },
        "steering-practice"
      )
      const second = await ctx.core.recheck({ id: ctx.id, settings: fixture, original: false })
      if (
        !Array.isArray(second.checks) ||
        !second.checks.length ||
        second.checks.some(
          (group) => !Array.isArray(group) || !group.length || group.some((row) => !Array.isArray(row) || row.length !== 3)
        )
      )
        fail("Independent check evidence is missing")
      const passed =
        candidate.after.passed === true && second.checks.every((group) => group.every(([, actual, expected]) => actual === expected))
      t.draft = JSON.stringify(draft, null, 2)
      t.result = { passed, run: candidate.key, checks: second.checks, fixture: JSON.stringify(fixture) }
      result = t.result
      feedback = passed ? "Both practice checks passed" : "Practice checks found a mismatch"
      break
    }
    case "tidy": {
      fields(c)
      human(ctx)
      s.helpers = s.helpers.filter((h) => h.status === "open" || h.request)
      const retained = new Set(s.helpers.flatMap((h) => h.ids))
      s.messages = s.messages.filter((m) => m.status !== "resolved" || retained.has(m.id))
      feedback = "Completed items cleared"
      break
    }
    default:
      fail("Unknown steering operation")
  }
  read(s)
  return { state: s, message: feedback, ...(result === undefined ? {} : { result }), ...(proposal ? { proposal } : {}) }
}

function practice(value, ctx, t) {
  const draft = parse(value),
    current = ctx.core.settings(ctx.id, ctx.core.current(ctx.book))
  if (!draft || Array.isArray(draft) || typeof draft !== "object" || Object.keys(draft).length !== Object.keys(current).length)
    fail("Use the complete rules JSON")
  for (const key of Object.keys(current)) {
    if (!Object.hasOwn(draft, key) || !integer(draft[key]) || draft[key] < 1 || draft[key] > ctx.core.contracts[ctx.id][key][2])
      fail("Invalid practice rule")
    if (key !== t.key && draft[key] !== current[key]) fail("Change only the highlighted rule")
  }
  if (ctx.id === "smithers" && t.key === "jobs" && draft.jobs > draft.ceiling) fail("Workers exceed the ceiling")
  return draft
}

export function guard(state, candidate, ctx) {
  human(ctx)
  assertOpen(state)
}

export function assertOpen(state) {
  blocked(read(state))
}

export function render(state, ctx) {
  const s = read(state),
    e = ctx.esc
  const input = (name, label, value = "", required = true) =>
    `<label>${e(label)}<input name="${e(name)}" value="${e(value)}"${required ? " required" : ""}></label>`
  const hidden = (name, value) => `<input type="hidden" name="${e(name)}" value="${e(value)}">`
  const form = (op, body, label, primary = false) =>
    `<form data-op="${e(op)}">${body}<button class="${primary ? "primary" : "outline"}">${e(label)}</button></form>`
  const details = (label, value) =>
    `<details><summary>${e(label)}</summary><pre><code>${e(JSON.stringify(value, null, 2))}</code></pre></details>`
  const runOptions = ctx.book.runs
    .map(
      (r, i) =>
        `<option value="${e(r.key)}"${r.key === s.focus.run ? " selected" : ""}>${e("Iteration " + (i + 1) + " · " + r.key.slice(0, 12))}</option>`
    )
    .join("")
  const runSelect = `<label>Iteration<select name="run" required>${runOptions}</select></label>`
  const changes = catchup(s),
    pending = s.messages.filter((m) => m.status !== "resolved")
  const rules = Object.entries(ctx.core.contracts[ctx.id])
    .map(([key, [label]]) => `<option value="${e(key)}"${key === s.focus.rule ? " selected" : ""}>${e(label)}</option>`)
    .join("")
  const repairFields = `<label>Rule<select name="key">${rules}</select></label>${input("value", "Value")}${input("reason", "Why")}`
  let html = `<section class="box"><div class="bar"><b>Steering</b><small>${e(s.stopped ? "Stopped" : pending.length + " pending")}</small></div><div class="draft">`
  html += `<p>Live: <code>${e(live(ctx) || "No recorded runs")}</code></p>`
  html += form("handoff", input("agent", "Agent", s.focus.agent) + input("task", "Task", s.task), "Hand off", true)
  html += form("inspect", "", "Read handoff")
  html += `<p>Last confirmed: ${e(s.focus.confirmed || "None")}</p>` + form("confirm", input("text", "Confirmed action"), "Confirm")
  html += `<p><b>${e(s.focus.rule || "Choose a rule")}</b> · <code>${e(s.focus.path)}</code></p><p>${e(s.focus.explanation)}</p><p>${e(s.focus.question)}</p>`
  if (runOptions) {
    html += form(
      "focus",
      runSelect +
        input("rule", "Highlight rule", s.focus.rule, false) +
        input("path", "Affected output", s.focus.path, false) +
        input("question", "Pending question", s.focus.question, false) +
        input("explanation", "Explanation", s.focus.explanation, false),
      "Focus",
      true
    )
    if (s.focus.run) {
      try {
        html += details("Selected evidence", projection(run(ctx, s.focus.run)))
      } catch {
        html += "<p>Selected run unavailable. Choose another iteration.</p>"
      }
    }
    html += form("pin", runSelect, "Pin beside live")
    if (s.pinned) {
      try {
        const diff = compare(ctx, s.pinned)
        html += details("Pinned and live · " + diff.changed.join(", "), diff) + form("compare", "", "Compare now")
      } catch {
        html += `<p>Pinned run unavailable. Select another iteration.</p>`
      }
    }
    html += form("boundary", hidden("run", live(ctx)), "Deliver at boundary")
  }
  html += form("message", input("text", "Next boundary"), "Queue", true)
  html += form("correct", repairFields, "Queue correction")
  html += form("urgent", input("text", "Urgent decision"), "Interrupt")
  html += form(s.stopped ? "resume" : "stop", "", s.stopped ? "Resume" : "Stop now")
  html += form("checkpoint", "", "Check write permission")
  html += `<ul>${pending.map((m) => `<li><b>${e(m.kind + " · " + m.status)}</b> ${e(m.text)}${m.kind === "correction" && m.status === "delivered" ? form("propose", hidden("id", m.id), "Verify correction", true) : ""}${m.status !== "queued" ? form("resolve", hidden("id", m.id) + input("text", "Resolution"), "Resolve") : ""}</li>`).join("")}</ul>`
  const routine = s.messages.filter((m) => m.kind === "update" && m.status === "delivered" && !s.helpers.some((h) => h.ids.includes(m.id)))
  if (routine.length)
    html += form(
      "helperOpen",
      `<label>Message IDs (JSON)<textarea name="ids" required>${e(JSON.stringify(routine.slice(0, 32).map((m) => m.id)))}</textarea></label>`,
      "Open helper"
    )
  html += s.helpers
    .map(
      (h) =>
        `<article><p>Helper <code>${e(h.id)}</code> · ${e(h.status)}</p>${h.status === "open" ? form("helperClose", hidden("id", h.id) + input("result", "Summary") + input("source", "Source") + input("request", "Unresolved request", "", false), "Return summary") : `<p>${e(h.result)}</p><p>Source: ${e(h.source)}</p><p>${e(h.request)}</p>${h.request ? form("helperResolve", hidden("id", h.id) + input("text", "Resolution"), "Resolve request") : ""}`}</article>`
    )
    .join("")
  html += details("Catch-up", changes)
  html += form("events", `<label>Reconnect events (JSON)<textarea name="events" required></textarea></label>`, "Receive events")
  html += form("ack", input("through", "Acknowledge through", s.cursor), "Acknowledge")
  html += s.drafts
    .map(
      (d) =>
        form("draft", hidden("id", d.id) + `<label>Draft ${e(d.id)}<textarea name="text">${e(d.text)}</textarea></label>`, "Save draft") +
        form("discard", hidden("id", d.id), "Discard draft")
    )
    .join("")
  html += form("draft", input("id", "Draft name") + `<label>Draft<textarea name="text"></textarea></label>`, "Keep draft")
  html += form("teach", repairFields, "Teach me this repair", true)
  if (s.teach) {
    const t = s.teach
    html += `<p>Practice · ${e(t.key)} → ${e(t.value)} · ${e(t.owner)}</p><p>${e(t.explanation)}</p>`
    html += form("takeover", "", "Pause / take over", true)
    html += form(
      "teachStep",
      hidden("token", t.token) +
        hidden("step", t.step + 1) +
        `<label>Rules JSON<textarea name="draft" required>${e(t.draft)}</textarea></label>` +
        input("explanation", "Explanation", t.explanation),
      "Demonstrate step"
    )
    html += form("practice", `<label>Your repair<textarea name="draft" required>${e(t.draft)}</textarea></label>`, "Test my repair", true)
    if (t.result) html += details(t.result.passed ? "Practice checks passed" : "Practice needs repair", t.result)
  }
  html += form("tidy", "", "Clear completed")
  return html + "</div></section>"
}
