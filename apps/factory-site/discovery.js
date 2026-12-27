// The same view is rebuilt for theme and tab changes. Keep each project's inputs in memory only.
const discoveryScopes = new Map()
function discoveryView(project = "local") {
  return `<section id="discovery" data-project="${esc(project)}" aria-label="Workflow discovery"></section>`
}

function discoveryExample() {
  const review = ["inspect", "edit", "test", "review"]
  const run = (id, title, agent, host, seconds) => ({
    repo: "Example / Pantry",
    id,
    title,
    agent,
    host,
    status: "shipped",
    steps: review,
    seconds,
    evidence: "Recipe checks passed"
  })
  return [
    run("01", "Keep ingredient units", "Claude Code", "Laptop", 420),
    run("02", "Sort the recipe index", "Gemini", "Studio", 360),
    run("03", "Preserve serving sizes", "Codex", "Mini", 480),
    { ...run("04", "Scale the shopping list", "Codex", "Mini", 300), heldOut: true },
    {
      repo: "Example / Pantry",
      id: "05",
      title: "Export a recipe",
      agent: "Claude Code",
      host: "Laptop",
      status: "running",
      progress: 65,
      evidence: "PDF preview ready"
    },
    {
      repo: "Example / Pantry",
      id: "06",
      parent: "05",
      title: "Check the print layout",
      agent: "Codex",
      host: "Mini",
      status: "blocked",
      progress: 80,
      decision: "Choose A4 or Letter",
      evidence: "2 layouts ready",
      transcript: "Both sizes fit on one page."
    },
    {
      repo: "Example / Pantry",
      id: "07",
      title: "Index new ingredients",
      agent: "Gemini",
      host: "Studio",
      status: "running",
      progress: 35,
      evidence: "7 of 20 indexed"
    }
  ]
}

function bindDiscovery() {
  const panel = get("#discovery")
  if (!panel) return
  const project = panel.dataset.project
  let current = discoveryScopes.get(project)
  const labels = { blocked: "Needs you", running: "Running", shipped: "Shipped" }
  const button = (action, label, option = "") =>
    `<button type="button" data-act="${action}" ${option}>${label}</button>`
  function download(name, text) {
    const link = document.createElement("a")
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }))
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  function details(run) {
    const { title, status, agent, host, index, progress, evidence, decision, children } = run
    return `<div class="ds-run">${run.parent ? "<b>" + esc(title) + "</b>" : ""}
      <div class="ds-meta">${esc(agent)} · ${esc(host)} · ${labels[status]}${progress === undefined ? "" : " · " + progress + "%"}</div>
      ${evidence ? "<div>" + esc(evidence) + "</div>" : ""}
      ${decision ? "<strong>" + esc(decision) + "</strong>" : ""}
      ${current.events[index].transcript ? `<div>${button("reveal", "Allow transcript for this run", `data-index="${index}" aria-expanded="false"`)}<pre hidden></pre></div>` : ""}
      ${children.map(details).join("")}</div>`
  }
  function activity() {
    const { roots, filter } = current
    const filters = { all: "All", ...labels }
    const visible = (key) => roots.filter((r) => key === "all" || r.overall === key)
    return `<section class="box"><div class="bar">${Object.entries(filters)
      .map(([key, name]) =>
        button("filter", name + " " + visible(key).length, `data-filter-by="${key}" aria-pressed="${filter === key}"`)
      )
      .join("")}</div>
    ${
      visible(filter)
        .map(
          (run) =>
            `<details class="ds-item"><summary><span class="ds-dot ${run.overall}"></span>${esc(run.title)}
      <small>${esc(run.repo)} · ${labels[run.overall]}</small></summary>${details(run)}</details>`
        )
        .join("") || '<div class="pad">No matching work</div>'
    }</section>`
  }
  function procedure(proposal, number) {
    const { steps, examples, check, accepted, dismissed } = proposal
    const action = (key, text, extra = "") => button(key, text, `data-number="${number}" ${extra}`)
    if (dismissed) return `<div class="ds-proposal">Dismissed ${action("undo", "Undo")}</div>`
    const cites = examples.map((e) => `<li>${esc(e.title)} · ${esc(e.agent)} · ${esc(e.id)}</li>`).join("")
    const saved =
      check.saved === undefined
        ? ""
        : `<div>${check.held.seconds}s vs ${check.baseline}s median · ${Math.abs(check.saved)}s ${check.saved === 0 ? "difference" : check.saved > 0 ? "faster" : "slower"}</div>`
    return `<div class="ds-proposal">
      <b>${esc(examples[0].repo)}</b>
      <div class="ds-steps">${steps.join(" → ")}</div>
      <details><summary>${examples.length} private examples</summary><ol>${cites}</ol></details>
      ${
        check.held
          ? `<div class="ds-check">Replay ${check.result} · ${check.matched}/${steps.length}
        ${check.result === "failed" && check.matched === steps.length ? "<div>All runs must ship.</div>" : ""}
        <div class="ds-meta">Held out · ${esc(check.held.title)} · ${esc(check.held.id)}</div>${saved}</div>`
          : '<div class="ds-check">Add a held-out run to test this procedure.</div>'
      }
      <div class="ds-controls">${
        accepted
          ? action("download", "Download SKILL.md", 'class="ds-primary"')
          : action("accept", "Accept", check.result === "passed" ? 'class="ds-primary"' : "disabled")
      }
      ${action("edit", "Edit")}${action("dismiss", "Dismiss")}</div>
      <form data-number="${number}" hidden>
        <label>Steps, separated by spaces<input name="steps" required autocomplete="off" spellcheck="false" value="${steps.join(" ")}"></label>
        <div class="ds-meta">${current.operations.join(", ")}</div><button type="submit">Replay changes</button>
      </form></div>`
  }
  function draw() {
    const markup = `<div class="ds-tools">
      <div><h2>Private activity</h2><span class="ds-meta">${current?.sample ? "Example data" : "Only in this tab"}${current ? " · " + current.events.length + " runs" : ""}</span></div>
      <div class="ds-controls">
      ${current ? button("forget", "Forget all") : button("example", "Try example")}
      ${button("import", current ? "Replace JSON" : "Choose JSON", 'class="ds-primary"')}
      <input type="file" accept=".json,application/json" aria-label="Session JSON" hidden></div></div>
      <div role="alert"></div>
      ${
        current
          ? `<div class="ds-grid">${activity()}<aside class="box"><div class="bar"><b>Reusable workflows</b></div>
        ${current.proposals.map(procedure).join("") || '<div class="pad">Repeat the same steps in three shipped sessions.</div>'}</aside></div>`
          : `<div class="box pad ds-start">${icon("discovery")}<div><b>Find a repeatable workflow</b>
            <div class="ds-meta">Choose three completed sessions and a fourth to test the steps.</div></div></div>`
      }
      <details class="ds-help"><summary>Import format</summary>
        <p>Select up to 1,000 runs in one JSON file, 4 MiB maximum. Mark one run per repository with heldOut to check the steps against its trace. Include transcripts only with permission.</p>
        ${button("sample", "Download example JSON")}</details>`
    // Include escaped labels, repeated held-out citations and editable steps in the final cap.
    if (markup.length > 3 * 1024 * 1024) {
      discoveryScopes.delete(project)
      current = undefined
      draw()
      panel.querySelector('[role="alert"]').textContent = "Select fewer sessions to display."
      return
    }
    panel.innerHTML = markup
  }
  function load(events, sample) {
    current = { events, ...discover(events), sample, filter: "all" }
    discoveryScopes.set(project, current)
    draw()
  }
  panel.onchange = async (event) => {
    const input = event.target
    if (input.type !== "file" || !input.files.length) return
    const file = input.files[0]
    input.value = ""
    input.disabled = true
    try {
      if (file.size > 4 * 1024 * 1024) throw new Error()
      const events = JSON.parse(await file.text())
      if (input.isConnected) load(events, false)
    } catch (error) {
      if (input.isConnected)
        panel.querySelector('[role="alert"]').textContent =
          error instanceof SyntaxError || !error.message ? "Choose valid JSON up to 4 MiB." : error.message
    } finally {
      input.disabled = false
    }
  }
  panel.onsubmit = (event) => {
    event.preventDefault()
    const form = event.target
    const proposal = current.proposals[form.dataset.number]
    const steps = form.elements.steps.value.trim().split(/\s+/)
    try {
      const check = current.evaluate(proposal.examples, steps)
      Object.assign(proposal, { steps, check, accepted: false })
      draw()
    } catch (error) {
      panel.querySelector('[role="alert"]').textContent = error.message
    }
  }
  panel.onclick = (event) => {
    const control = event.target.closest("[data-act]")
    if (!control) return
    const { act, index, number, filterBy } = control.dataset
    const proposal = current?.proposals[number]
    switch (act) {
      case "import":
        return panel.querySelector('input[type="file"]').click()
      case "sample":
        return download("example.json", JSON.stringify(discoveryExample(), null, 2))
      case "example":
        return load(discoveryExample(), true)
      case "forget":
        discoveryScopes.clear()
        current = undefined
        break
      case "filter":
        current.filter = filterBy
        break
      case "reveal": {
        const text = control.nextElementSibling
        text.textContent = text.hidden ? current.events[index].transcript : ""
        text.hidden = !text.hidden
        control.setAttribute("aria-expanded", String(!text.hidden))
        control.textContent = text.hidden ? "Allow transcript for this run" : "Hide transcript"
        return
      }
      case "edit": {
        const form = control.closest(".ds-proposal").querySelector("form")
        form.hidden = !form.hidden
        if (!form.hidden) form.elements.steps.focus()
        return
      }
      case "accept":
        proposal.accepted = proposal.check.result === "passed"
        break
      case "dismiss":
        proposal.dismissed = true
        break
      case "undo":
        proposal.dismissed = false
        break
      case "download":
        if (proposal.accepted) download("SKILL.md", current.skill(proposal.steps))
        return
    }
    draw()
  }
  draw()
}
