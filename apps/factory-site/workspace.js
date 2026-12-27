function previewChecks(result) {
  if (!Array.isArray(result?.checks) || !Array.isArray(result?.before)) return ""
  return `<section class="box"><div class="bar"><b>Preview</b><small>No change submitted</small></div><div class="draft">
  <div class="checks-header"><b>Case</b><span>Before</span><span>After</span><span>Expected</span></div>
  ${result.checks
    .map(
      (checks, i) =>
        `<h4>${i ? "Alternate" : "Default"}</h4>${checks
          .map(([name, actual, want], j) => {
            const prior = result.before[i][j][1]
            return `<div class="checks-header"><span>${esc(name)}</span><code class="${prior === want ? "" : "miss"}">${esc(prior)}</code><code class="${actual === want ? "hit" : "miss"}">${esc(actual)}</code><code>${esc(want)}</code></div>`
          })
          .join("")}`
    )
    .join("")}
  </div></section>`
}

// A command only targets the exact revision shown to the user. The Node
// host enforces the same condition inside its SQLite compare-and-swap.
async function bindWorkspace({ el, engine, book, name, route, commit, local }) {
  let current = book
  const tools = engine.lab.labels
  const hints = {
    intake: "Test a change before you send it. A maintainer can turn your example into a permanent check.",
    outputs:
      "Pick a number in a generated file to find the rule behind it. Stage an edit to see which files would change.",
    rulings: "Record who requested a rule, how long it applies and which changes need another review.",
    simplify:
      "Try rebuilding without a rule. If the files change, keep the example that explains why the rule matters.",
    sequences:
      "Capture a behavior to protect during a rewrite. Replay it against both working and deliberately broken versions.",
    coverage:
      "Choose a proposal and list the interactions it needs to cover. Look for an empty cell before accepting it.",
    catalog: "Package assignments and checks together so the browser, CLI and agents use the same definition.",
    dispatch:
      "Queue related changes. Pause new work while active jobs finish, then check the repaired base before resuming.",
    steering: "Hand an agent a task, then guide its next step. Use Stop now to block new proposals and approvals.",
    environments:
      "Save a recipe, restore it in an isolated draft and try a fix. Availability is reported manually. Checks run here.",
    costs: "Agree on the workload before comparing results. Review timings from Changes or import measured costs."
  }
  if (!Object.hasOwn(tools, name)) throw Error("Choose a workspace tool")
  const link = (key) => esc(route("lab-" + encodeURIComponent(key)))
  const query = (s) => el.querySelector(s)
  const activity = () => current.lab?.events ?? []
  let request = 0,
    stopDictation
  async function draw(note = "", key = "", result = null) {
    stopDictation?.()
    const generation = ++request
    const captured = current
    const section = await engine.lab.render(captured, name)
    if (!el.isConnected || generation !== request) return
    const { base, version, guide } = engine.lab.read(captured, name)
    const entries = activity().slice(-12).reverse()
    const table = name === "intake" ? previewChecks(result) : ""
    const expanded = Array.from(el.querySelectorAll("details[open] > summary"), (s) => s.textContent)
    el.innerHTML = `<div class="review-heading"><div>
      <small>${local ? "LOCAL RUNNER" : "THIS BROWSER"} · V${captured.accepted.length}</small><h2>${tools[name]}</h2></div>
      <div class="flex"><a class="outline" href="${route()}">Back to changes</a>
      <button class="outline" id="lab-refresh">Refresh</button></div></div>
      <div class="lab-layout">
      <nav class="lab-nav" aria-label="Workspace tools">${Object.entries(tools)
        .map(([id, label]) => `<a href="${link(id)}" ${id === name ? 'aria-current="page"' : ""}>${label}</a>`)
        .join("")}</nav>
      <div class="lab-content">
        <p class="lab-intro">${hints[name]}</p>
        ${name !== "steering" && (captured.lab?.steering?.stopped || captured.lab?.steering?.messages.some((m) => m.kind === "decision" && m.status !== "resolved")) ? `<a class="textlink" href="${link("steering")}">Writes paused · Open control room →</a>` : ""}
        <div role="status" tabindex="-1" class="lab-note">${esc(note)}${key ? ` <a class="textlink" href="${esc(route(encodeURIComponent(key)))}">Review proposal →</a>` : ""}</div>
        ${table || (result !== null && result !== undefined ? `<details class="box draft"><summary>Action result</summary><pre>${esc(JSON.stringify(result, null, 2))}</pre></details>` : "")}
        ${section}
        ${guide ? `<details class="box draft"><summary>CLI and MCP guide</summary><pre>${esc(guide)}</pre></details>` : ""}
        ${entries.length ? `<details class="box draft"><summary>Recent activity</summary>${entries.map((e) => `<div><small>${esc(e.at)} · ${esc(e.actor)}</small><p><a class="textlink" href="${link(e.name)}">${esc(tools[e.name])}</a> · ${esc(e.op)}${e.key ? ` · <a class="textlink" href="${esc(route(encodeURIComponent(e.key)))}">Review proposal</a>` : ""}</p></div>`).join("")}</details>` : ""}
      </div></div>`
    for (const summary of el.querySelectorAll("details > summary"))
      if (expanded.includes(summary.textContent)) summary.parentElement.open = true
    const active = query(".lab-nav [aria-current]")
    if (active.offsetLeft + active.clientWidth > active.parentElement.clientWidth)
      active.parentElement.scrollLeft = active.offsetLeft - active.parentElement.offsetLeft
    const status = query('[role="status"]')
    if (note) status.focus()
    query("#lab-refresh").onclick = () => {
      stopDictation?.()
      show()
    }
    attachDictation(el).then((dispose) => {
      if (generation !== request || !el.isConnected) dispose?.()
      else stopDictation = dispose
    })
    if (name === "steering" && captured.lab?.steering?.teach?.owner === "agent") {
      el.onkeydown = (event) => {
        if (event.key === "Escape" && !el.hasAttribute("aria-busy")) {
          event.preventDefault()
          query('form[data-op="takeover"]')?.requestSubmit()
        }
      }
    } else el.onkeydown = null
    // File links are internal to this shadow root. Keep the repository URL.
    for (const anchor of el.querySelectorAll('a[href^="#output-"]')) {
      anchor.onclick = (event) => {
        event.preventDefault()
        const target = el.querySelector("#" + CSS.escape(anchor.hash.slice(1)))
        if (!target) return
        for (let node = target; node !== el; node = node.parentElement) if (node.tagName === "DETAILS") node.open = true
        target.scrollIntoView({ block: "center" })
      }
    }
    const reporter = query('form[data-op="author"]')
    if (reporter) {
      const preview = document.createElement("button")
      preview.type = "submit"
      preview.className = "outline"
      preview.formNoValidate = true
      preview.textContent = "Try this value"
      preview.dataset.preview = "yes"
      reporter.append(preview)
    }
    for (const form of el.querySelectorAll("form[data-op]")) {
      const json = form.querySelector('textarea[name="json"]')
      if (json) {
        const file = document.createElement("input")
        file.type = "file"
        file.accept = ".json"
        file.setAttribute("aria-label", "Load JSON file")
        file.onchange = async () => {
          try {
            const data = file.files[0]
            if (!data) return
            if (data.size > 262144) throw Error("Choose a file under 256 KiB.")
            json.value = await data.text()
          } catch (error) {
            status.textContent = error.message
            status.focus()
          }
        }
        form.insertBefore(file, form.firstChild)
      }
      form.onsubmit = async (event) => {
        event.preventDefault()
        if (el.hasAttribute("aria-busy")) return
        el.setAttribute("aria-busy", "true")
        status.textContent = "Working…"
        const command = Object.fromEntries(new FormData(form))
        command.op = event.submitter?.dataset.preview ? "try" : form.dataset.op
        try {
          const { book, reply } = await commit("lab", { base, version, name, command })
          if (!el.isConnected) return
          current = book
          if (reply.download) saveWorkshop(reply.download.name, reply.download.text)
          const retain = command.op === "try" ? command : null
          await draw(reply.message || "Saved", reply.key, reply.result)
          if (retain) {
            const form = query('form[data-op="author"]')
            for (const key of Object.keys(retain))
              if (form.elements.namedItem(key)) form.elements.namedItem(key).value = retain[key]
          }
        } catch (error) {
          status.textContent = error.message
          status.focus()
        } finally {
          el.removeAttribute("aria-busy")
        }
      }
    }
  }
  await draw()
}
