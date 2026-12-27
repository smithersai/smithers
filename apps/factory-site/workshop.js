const workshopScript = document.currentScript.textContent
let issueDraft
let loadedWorkshop
function loadWorkshop() {
  return (loadedWorkshop ??= (async () => {
    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(archive.core), (x) => x.charCodeAt(0))], { type: "text/javascript" })
    )
    try {
      return (await import(url)).workshop
    } finally {
      URL.revokeObjectURL(url)
    }
  })())
}

function saveWorkshop(name, value) {
  const blob =
    value instanceof Blob
      ? value
      : new Blob([typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n"], {
          type: "application/octet-stream"
        })
  const link = document.createElement("a")
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

function workshopView() {
  return '<section id="workshop" aria-label="Changes"><p role="status">Opening the local Smithers engine…</p></section>'
}

async function bindWorkshop(id, step, view) {
  const el = get("#workshop")
  const { revision, variants, license } = recordings[id]
  const storage = "factory/rules/1/" + id + "/" + revision
  const local = window.localFactory === true && location.hostname === "127.0.0.1"
  const route = (key) => "#" + id + "/workshop" + (key ? "/" + key : "")
  const qs = (selector) => el.querySelector(selector)
  const failures = (e) => {
    const target = qs("[role=status]")
    if (target) {
      target.textContent = e.message
      target.scrollIntoView({ block: "nearest" })
    }
  }
  try {
    if (local && /^unlock-[a-f0-9-]{36}$/.test(step)) {
      sessionStorage.factoryAccess = step.slice(7)
      history.replaceState(null, "", route())
      step = ""
    }
    const engine = await loadWorkshop()
    async function remote(method, data) {
      const response = await fetch("/review", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionStorage.factoryAccess, "Content-Type": "application/json" },
        body: JSON.stringify({ id, method, data })
      })
      if (!response.ok)
        throw Error(
          response.status === 403
            ? "Open the unlock link from your local runner in this tab first."
            : await response.text()
        )
      return response.json()
    }
    const load = () => JSON.parse(localStorage.getItem(storage)) ?? engine.start(id)
    const book = local ? await remote("read") : load()
    if (step?.startsWith("lab-")) {
      await bindWorkspace({ el, engine, book, name: step.slice(4), route, commit, local })
      return
    }
    const head = engine.head(book)
    const active = engine.current(book)
    const values = engine.settings(id, active)
    const contract = engine.contracts[id]
    const run = engine.lookup(book, step)
    const approved = book.accepted.includes(step)
    const pending = run && run.input.base === head
    const lookup = (key) => engine.lookup(book, key)
    const pin = revision.slice(0, 8)
    const toolName = id + "-factory.mjs"
    const button = (action, label) => `<button class="outline" type="button" data-do="${action}">${label}</button>`
    const issueLink = (n) =>
      n
        ? `<a class="textlink" href="https://github.com/${recordings[id].owner}/${id}/issues/${Number(n)}">${id} #${Number(n)} ↗</a>`
        : ""
    const title = (record) =>
      record.input.op === "change" ? contract[record.input.key][0] + " → " + record.input.value : record.input.reason
    const issue = (record) =>
      `<a class="issue" href="${route(record.key)}"><b>${esc(title(record))}</b><span>${esc(record.input.reason)}</span><small>${record.key.slice(0, 8)} · ${book.accepted.includes(record.key) ? "Accepted" : record.input.base !== head ? "Stale" : record.after.passed ? "Awaiting review" : "Failed"}</small></a>`
    const draftIssue = step?.match(/^issue-([1-9][0-9]{0,8})$/)?.[1]
    if (view === "issues") {
      const repo = recordings[id].owner + "/" + id
      const linked = book.runs.filter((r) => r.input.issue).reverse()
      el.innerHTML = `<div class="review-heading"><div><h2>Issues</h2><p>Turn a report from ${repo} into a regression test for both profiles.</p></div>
      <div class="flex"><a class="primary" href="${route("lab-intake")}">Suggest behavior</a>
      <a class="outline" href="https://github.com/${repo}-factory/issues">Generator issues ↗</a></div></div>
      <div role="status"></div><div class="review-layout">
      <div class="box"><div class="bar"><b>${icon("issues")}Target repository</b><a class="textlink" href="https://github.com/${repo}/issues">All issues ↗</a></div>
      <form class="draft"><label>Issue number<input name="number" required type="number" min="1" max="999999999" placeholder="GitHub #"></label>
      <div class="flex"><button type="submit" class="primary">Start from issue</button>${local ? "" : button("list", "Load public issues")}</div></form>
      <div id="list"></div></div><aside><section class="box"><div class="bar"><b>Linked proposals</b><small>${linked.length}</small></div>
      ${linked.map((r) => `<div class="draft">${r.input.steps ? `<p>Proposed procedure · ${r.steps.map((s) => esc(s.action) + " (" + esc(s.agent) + ")").join(" → ") || "Clear assignments"}</p>` : ""}${issueLink(r.input.issue)}${issue(r)}</div>`).join("") || '<p class="draft">Propose a change to link its issue, rule and verification here.</p>'}</section></aside></div>`
      qs("form").onsubmit = (e) => {
        e.preventDefault()
        location.hash = route("issue-" + qs("form").elements.number.valueAsNumber)
      }
      const showIssues = qs('[data-do="list"]')
      if (showIssues)
        showIssues.onclick = async () => {
          showIssues.disabled = true
          try {
            const response = await fetch("https://api.github.com/repos/" + repo + "/issues?state=open&per_page=30", {
              credentials: "omit",
              redirect: "error",
              signal: AbortSignal.timeout(10000)
            })
            if (!response.ok) throw Error()
            const rows = (await response.json()).filter(
              (x) => !x.pull_request && Number.isSafeInteger(x.number) && x.number > 0 && x.number < 1e9
            )
            qs("#list").innerHTML =
              rows
                .map(
                  (x) =>
                    `<a class="issue" href="${route("issue-" + x.number)}"><b>#${x.number} ${esc(x.title)}</b><small>Draft a rule →</small></a>`
                )
                .join("") || '<p class="draft">No open issues in this page of results.</p>'
            for (const [i, a] of qs("#list").querySelectorAll("a").entries())
              a.onclick = () => {
                issueDraft = { id, n: String(rows[i].number), title: String(rows[i].title).slice(0, 240) }
              }
          } catch {
            failures(Error("Couldn’t load public issues. Enter an issue number or open GitHub."))
          } finally {
            showIssues.disabled = false
          }
        }
      return
    }
    const revisions = book.accepted.map(lookup)
    const describe = (set) =>
      Object.entries(set)
        .map(([k, v]) => contract[k][0] + " · " + v)
        .join(" / ")
    const stack = `<section class="box"><div class="bar"><b>${icon("history")}Mythical history</b><small>v${revisions.length}</small></div>
      <div class="draft"><p>Keep the shortest set of rules that can rebuild this release. Every edit keeps the original decisions below.</p>
      ${
        active.length
          ? active
              .map(
                (
                  { set, sources },
                  i
                ) => `<div class="rule"><b>${esc(describe(set))}</b><small>Decisions ${sources.map((n) => `<a href="${route(book.accepted[n - 1])}">#${n}</a>`).join(", ")}</small>
        <div class="flex">${i ? button("up/" + i, "Move up") : ""}${Object.keys(set).length > 1 ? button("split/" + i, "Split") : ""}${button("remove/" + i, "Remove")}</div></div>`
              )
              .join("")
          : `<div class="rule">${esc(describe(values))}<small>Recorded defaults</small></div>`
      }
      ${active.length > 1 ? button("fold", "Combine " + active.length + " rules into one") : ""}</div>
      <details><summary>Decisions &amp; restore · ${revisions.length}</summary><div class="draft">
      ${revisions
        .map(
          (record, i) =>
            issue(record) + (i + 1 < revisions.length ? button("restore/" + (i + 1), "Restore v" + (i + 1)) : "")
        )
        .reverse()
        .join("")}
      ${revisions.length ? button("restore/0", "Restore recording") : "No changes accepted yet."}</div></details></section>`
    const bridge = `<section class="box"><div class="bar"><b>${icon("terminal")}Connect an agent</b></div><div class="draft">
      <p>Run this edition with Node 24. Your CLI, MCP clients and review tab share a private local database.</p>
      ${button("runner", "Download runner")}
      <details><summary>Setup &amp; MCP configuration</summary><p>Inspect the script. To continue your accepted edits on a fresh branch, save the recipe and run the first command once. Start the server and open its private link.</p>
      <pre>node ${toolName} adopt ${id}-recipe.json
node ${toolName} serve</pre>
      <p>Use an absolute path in your client. Only the review page can accept changes.</p>
      <pre>${esc(JSON.stringify({ mcpServers: { factory: { command: "node", args: ["/path/to/" + toolName, "mcp"] } } }, null, 2))}</pre>
      <p>To compare a running Cloud workspace, set FACTORY_WORKSPACE and FACTORY_TOKEN only on the local server. Its existing time limit and billing apply. The browser never sees the token.</p><p>Return a branch with <code>node ${toolName} recipe</code>. Use a separate FACTORY_HOME for each fork.</p></details></div></section>`
    const selected = engine.playbook(book)
    const choices =
      discoveryScopes.get(id)?.proposals.filter((p) => p.accepted && !p.dismissed && p.steps.length <= 32) ?? []
    const jobs = selected.length ? selected.map((s) => s.action) : ["inspect", "edit", "test", "review"]
    const workflows = [jobs, ...choices.map((p) => p.steps)]
    const plan = `<details><summary>Assign a workflow${selected.length ? " · " + selected.length + " steps" : ""}</summary>
      <p>Accept a trace in <a class="textlink" href="#${id}/discovery">Workflows</a> to reuse its steps. Only operation names and assignments travel with your recipe.</p>
      <label>Procedure<select name="procedure"><option value="">${selected.length ? "Keep current assignments" : "No workflow"}</option>
      ${workflows.map((steps, i) => `<option value="${i}">${i ? "Accepted " + i : selected.length ? "Reassign" : "Standard"} · ${steps.join(" → ")}</option>`).join("")}
      ${selected.length ? '<option value="clear">Clear assignments</option>' : ""}</select></label><div id="assign"></div></details>`
    const reports = book.activity?.[head] ?? []
    const work = selected.length
      ? `<section class="box"><div class="bar"><b>Agent handoff</b><small>${reports.length} / ${selected.length}</small></div>
      <div class="draft">${selected.map((s, i) => `<p><b>${i + 1}. ${esc(s.action)} · ${esc(s.agent)}</b><br>${reports[i] ? "Reported · " + esc(reports[i].evidence) : i === reports.length ? "Next" : "Waiting"}</p>`).join("")}
      <p>Set FACTORY_AGENT to the assigned name on each MCP client. Have it call <code>factory_next</code>, do the work, then call <code>factory_report</code>. Refresh for reports. These are self-reported updates.</p></div></section>`
      : ""
    const edit = `<section class="box"><div class="bar"><b>${icon("issues")}New change</b><small>Based on v${revisions.length}</small></div>
      <form id="proposal" class="draft"><label>What needs to change?<textarea required rows="2" maxlength="240" name="reason" autocomplete="off"></textarea></label>
      <div class="fields"><label>Issue number <small>· optional</small><input name="issue" type="number" min="1" max="999999999" placeholder="GitHub #"></label><label>Owning rule<select name="key">${Object.entries(
        contract
      )
        .reverse()
        .map(([key, [label]]) => `<option value="${key}">${label}</option>`)
        .join("")}</select></label>
      <label>New value<input name="value" type="number" min="1" required step="1"></label></div>
      ${plan}<div id="impact"></div><button type="submit" class="primary">${icon("actions")}Rebuild both profiles</button></form></section>`
    const trail = book.runs.filter((r) => !book.accepted.includes(r.key)).reverse()
    el.innerHTML = `<div class="review-heading"><div><small>${local ? "LOCAL RUNNER" : "THIS BROWSER"} · ${pin} · NO MODEL CALLS</small>
      <h2>${run ? esc(title(run)) : "Change the recipe"}</h2>
      <p>${run ? esc(run.input.reason) : "Turn feedback into a rule and a regression test. Compare the result before you accept it."}</p></div>
      <div class="flex">${run ? `<a class="outline" href="${route()}">New change</a>` : ""}<a class="outline" href="${route("lab-intake")}">Workspace tools</a>${button("recipe", "Save recipe")}${!local ? button("import", "Open recipe") : ""}<input type="file" accept=".json" hidden></div></div>
      <div role="status">${step && !run && !draftIssue ? "This run isn’t in this branch. Open the original browser or local runner." : ""}</div>
      <div class="review-layout"><div>${run ? evidence(run) : edit}
      ${trail.length ? `<section class="box"><div class="bar"><b>Proposals</b><small>${trail.length}</small></div>${trail.map(issue).join("")}</section>` : ""}</div>
      <aside>${stack}${work}${bridge}</aside></div>`
    function evidence(r) {
      const base = book.accepted.indexOf(r.input.base) + 1
      const ancestor = { ...book, accepted: book.accepted.slice(0, base) }
      const { before, after, patches } = engine.preview(ancestor, r.input)
      const loop = r.reversal.length
        ? `<div class="trade"><b>This reverses an earlier decision</b>
        ${r.reversal.map((k) => issue(lookup(k))).join("")}
        <p>Returning to ${r.input.value} supersedes the current value. Decide which requirement takes priority.</p></div>`
        : ""
      return `<section class="box"><div class="bar"><b>${icon("checks")}${!r.after.passed ? "Checks failed" : approved ? "Accepted · v" + (book.accepted.indexOf(r.key) + 1) : pending ? "Ready for human review" : "Stale proposal"}</b><small>${esc(r.host)} · ${r.key.slice(0, 8)}</small></div>
        <div class="draft">${r.input.steps ? `<p>Proposed procedure · ${r.steps.map((s) => esc(s.action) + " (" + esc(s.agent) + ")").join(" → ") || "Clear assignments"}</p>` : ""}${issueLink(r.input.issue)}${loop}<div class="checks-header"><b>Regression checks</b><span>Before</span><span>After</span><span>Expected</span></div>
        ${variants
          .map(
            (v, i) =>
              `<h4>${products[id].profiles[i]}</h4>${r.after.checks[i]
                .map(([name, value, want], j) => {
                  const prior = r.before.checks[i][j][1]
                  return `<div class="checks-header"><span>${esc(name)}</span><code class="${prior === want ? "" : "miss"}">${esc(prior)}</code><code class="${value === want ? "hit" : "miss"}">${esc(value)}</code><code>${esc(want)}</code></div>`
                })
                .join("")}`
          )
          .join("")}
        <p>${r.before.passed ? "Both versions satisfy the checks." : "The previous version fails this requirement."} ${r.after.passed ? "Both proposed profiles pass." : "Inspect the failed check."}</p>
        <p>${r.before.reused ? `Baseline reused from <a class="textlink" href="${route(r.before.reused)}">${r.before.reused.slice(0, 8)}</a> · Candidate ${r.after.ms} ms` : `Paired checks · ${r.before.ms} → ${r.after.ms} ms · One sample`} · Compute cost unknown</p>
        ${r.after.workspaces
          .filter((w) => w?.manifest)
          .map(
            (
              w
            ) => `<details><summary>${esc(w.profile)} · ${w.manifest.executed.length} of ${w.manifest.expected.length} required tests passed</summary>
        <pre>${esc(w.manifest.expected.map((t) => (w.manifest.executed.includes(t) ? "Passed" : "No passing result") + " · " + t).join("\n"))}</pre>${w.diagnostics?.length ? `<pre>${esc(w.diagnostics.join("\n"))}</pre>` : ""}</details>`
          )
          .join("")}
        <details><summary>Step history &amp; reuse</summary>
        <p>${r.before.reused ? "Reused the verified parent because both the build and the test inputs match." : "Re-ran the baseline against the requested contract."} The candidate always executes both checks. Each profile starts with an empty store.</p>
        ${variants
          .map(
            (v, i) =>
              `<h4>${v.profile}</h4>${book.runs
                .slice(0, book.runs.indexOf(r) + 1)
                .slice(-10)
                .reverse()
                .map(
                  (previous) =>
                    `<a class="issue" href="${route(previous.key)}"><b>${esc(describe(engine.settings(id, previous.stack)))}</b><small>${esc(previous.host)} · ${previous.after.durations[i]} ms · Fresh · ${previous.after.passed ? "Passed" : "Failed"}</small></a>`
                )
                .join("")}`
          )
          .join("")}</details>
        <small>${r.prefixes.length ? r.prefixes.length + " intermediate builds passed. " : ""}${id === "smithers" ? "Scheduler and graph run with an in-memory journal." : "Both clients run against isolated in-memory state."} No model spend.</small>
        <p>${r.after.workspaces.every(Boolean) ? r.after.workspaces.map((w) => esc(w.profile) + " · " + (w.failure ? esc(w.failure) : w.tests + " Node tests passed")).join(" / ") + ". Times include Node startup." + (id === "tevm" ? " Effect tests use bundled Effect modules and Node type stripping. Run the original factory for VibeLang compilation." : "") : "Browser checks use precompiled clients. Download the runner to execute the generated Node tests."}</p>
        <div class="flex">${pending && r.after.passed ? `<button class="primary" data-do="accept">${r.reversal.length ? "Resolve &amp; accept" : "Accept rule"}</button>` : ""}${button("receipt", "Save evidence")}${local && book.canCloud && (pending || r.key === head) && r.after.passed ? button("cloud", "Compare in Cloud") : ""}</div>
        ${book.cloud?.[r.key]?.receipt === r.receipt ? `<p>Cloud matched the local output and checks · ${book.cloud[r.key].durationMs} ms · ${esc(book.cloud[r.key].executionId)}</p>` : ""}</div></section>
        ${variants
          .map(
            (
              v,
              i
            ) => `<section class="box"><div class="bar"><b>${v.profile} · ${patches[i].length} changed</b>${button("save/" + i, "Download .tar")}</div>
        ${after[i].map((file, j) => (patches[i].includes(file.path) ? `<details ${file.id === "rules" ? "open" : ""}><summary>${file.path}</summary><div class="source">${diff(before[i][j].text, file.text).body}</div></details>` : "")).join("")}
        <details><summary>All files &amp; SHA-256</summary><div class="draft">${r.digests[i].map((s) => `<p>${esc(s.path)} · ${s.kind}<code class="hash">${esc(s.sha)}</code></p>`).join("")}</div></details></section>`
          )
          .join("")}
        <section class="box draft"><b>Execution receipt</b><p>v${base} · ${esc(r.time)} · Smithers Flow</p>Before <code class="hash">${esc(r.before.executionId)}</code>After <code class="hash">${esc(r.after.executionId)}</code>Output <code class="hash">${esc(r.output)}</code>Receipt <code class="hash">${esc(r.receipt)}</code></section>`
    }

    async function commit(method, data) {
      if (local) return remote(method, data)
      if (!navigator.locks) throw Error("Open in a secure browser to save a change.")
      return navigator.locks.request(storage, async () => {
        const latest = load()
        if (method === "lab") {
          const change = await engine.lab.apply(latest, data, true)
          localStorage.setItem(storage, JSON.stringify(change.book))
          return change
        }
        if (method === "approve" && data.version !== (latest.lab?.version ?? 0))
          throw Error("Workspace changed. Refresh to review current decisions.")
        const run = method === "propose" ? await engine.verify(latest, data, "Browser") : null
        const next =
          method === "approve"
            ? await engine.approve(latest, data.key, data.receipt)
            : method === "import"
              ? await engine.replay(data)
              : engine.record(latest, run)
        if (next.id !== id) throw Error("Choose a recipe from this repository.")
        if (method === "import" && (latest.runs.length || latest.accepted.length || latest.lab))
          throw Error("Open the recipe in a fresh browser profile to keep your edits.")
        localStorage.setItem(storage, JSON.stringify(next))
        return run ? run.key : next
      })
    }
    async function apply(action) {
      if (el.hasAttribute("aria-busy")) return
      el.setAttribute("aria-busy", "true")
      qs("[role=status]").textContent = "Checking the recipe…"
      try {
        const key = await action()
        if (!el.isConnected) return
        if (route(key) === location.hash) show()
        else location.hash = route(key)
        window.scrollTo(0, 0)
      } catch (e) {
        failures(e)
      } finally {
        el.removeAttribute("aria-busy")
      }
    }
    const propose = (input) =>
      apply(async () => {
        return commit("propose", input)
      })
    const form = qs("form")
    if (form) {
      const { key, value, reason, issue } = form.elements
      const procedure = form.elements.procedure
      procedure.onchange = () => {
        const steps = workflows[procedure.value] ?? []
        qs("#assign").innerHTML = steps
          .map(
            (action, i) =>
              `<label>${i + 1}. ${action}<select data-action="${action}">${engine.agents.map((agent) => `<option ${selected[i]?.agent === agent ? "selected" : ""}>${agent}</option>`).join("")}</select></label>`
          )
          .join("")
        impact()
      }
      const input = () => ({
        ...(procedure.value !== ""
          ? {
              steps: Array.from(form.querySelectorAll("[data-action]"), (el) => ({
                action: el.dataset.action,
                agent: el.value
              }))
            }
          : {}),
        base: head,
        op: "change",
        reason: reason.value.trim(),
        key: key.value,
        value: value.valueAsNumber,
        ...(issue.value ? { issue: issue.valueAsNumber } : {})
      })
      // Keep the file comparison open through partial input and validation.
      let filesOpen = false
      function impact() {
        const div = qs("#impact")
        filesOpen = div.querySelector("details")?.open ?? filesOpen
        try {
          const p = engine.preview(book, input())
          const shadow = active.filter((rule) => Object.hasOwn(rule.set, key.value)).at(-1)
          div.removeAttribute("data-invalid")
          div.innerHTML = `<div class="impact-line">${issueLink(p.input.issue)}<b>${esc(contract[key.value][0])}</b>
          <span class="impact-values"><span>${values[key.value]}</span> → <strong>${p.next[key.value]}</strong></span></div>
          <p>${shadow ? "Supersedes decision #" + shadow.sources.join(", #") + ". " : ""}${p.reversal.length ? "An earlier decision will be reversed. " : ""}${p.patches.flat().length} changed files across two profiles.</p>
          <details${filesOpen ? " open" : ""}><summary>Preview affected files</summary>
          <div class="impact-profiles">${p.patches
            .map(
              (paths, i) =>
                `<div><h4>${esc(variants[i].profile)} <span>${paths.length}</span></h4><pre>${esc(paths.join("\n") || "Identical output")}</pre></div>`
            )
            .join("")}</div></details>`
        } catch (error) {
          div.setAttribute("data-invalid", "")
          div.textContent = error.message
        }
      }
      function reset() {
        const [, , max, sample, n] = contract[key.value]
        value.max = max
        value.value = values[key.value] === n ? n + 1 : n
        if (!reason.value || Object.values(contract).some((entry) => entry[3] === reason.value)) reason.value = sample
        impact()
      }
      key.onchange = reset
      form.oninput = impact
      reset()
      if (draftIssue) {
        issue.value = draftIssue
        reason.value = issueDraft?.id === id && issueDraft.n === draftIssue ? issueDraft.title : ""
        issueDraft = undefined
        reason.placeholder = "Describe the failing behavior"
        impact()
      }
      form.onsubmit = (event) => {
        event.preventDefault()
        propose(input())
      }
    }
    const importer = qs('input[type="file"]')
    importer.onchange = () =>
      apply(async () => {
        const file = importer.files[0]
        if (!file || file.size > 1000000) throw Error("Select a recipe under 1 MB.")
        const recipe = JSON.parse(await file.text())
        if (!confirm("Replay this recipe as a private fork? Review its decisions before sharing.")) return ""
        const next = await commit("import", recipe)
        return next.accepted.at(-1)
      })
    for (const control of el.querySelectorAll("[data-do]"))
      control.onclick = async () => {
        const [op, number] = control.dataset.do.split("/")
        const index = Number(number)
        try {
          switch (op) {
            case "recipe":
              return saveWorkshop(id + "-recipe.json", engine.exportRecipe(book))
            case "import":
              return importer.click()
            case "runner":
              return saveWorkshop(
                toolName,
                archive.cli +
                  "\nconst moduleBytes='" +
                  archive.core +
                  "'\nconst {workshop}=await import('data:text/javascript;base64,'+moduleBytes)\nawait hostFactory(workshop," +
                  JSON.stringify(workshopScript) +
                  "," +
                  JSON.stringify(id) +
                  ",process.argv.slice(2),moduleBytes)\n"
              )
            case "receipt":
              return saveWorkshop(id + "-" + step.slice(0, 8) + ".json", run)
            case "save": {
              const files = engine.files(id, run.stack, !run.stack.length)[index]
              await verify(files.map((s, i) => ({ ...s, sha256: run.digests[index][i].sha })))
              saveWorkshop(id + "-" + variants[index].profile + ".tar", pack(files, license))
              return
            }
            case "cloud": {
              if (
                confirm(
                  "Send the public profile and numeric settings to your running Cloud workspace? Existing session charges continue."
                )
              )
                return apply(() => remote("cloud", { key: run.key }))
              return
            }
            case "accept":
              return apply(async () => {
                await commit("approve", { key: run.key, receipt: run.receipt, version: book.lab?.version ?? 0 })
                return run.key
              })
            default: {
              const reason =
                op === "fold"
                  ? "Combine equivalent rules"
                  : op === "restore"
                    ? "Restore v" + index
                    : control.textContent + " · rule " + (index + 1)
              return propose({ op, reason, base: head, ...(number === undefined ? {} : { index }) })
            }
          }
        } catch (e) {
          failures(e)
        }
      }
  } catch (error) {
    failures(error)
  }
}

function proofPanel(id) {
  const { owner, revision } = recordings[id]
  const refresh = archive.refresh[id]
  const reports = archive.trees[id].entries.filter((e) => /^docs\/regeneration\/.+\.json$/.test(e.path) && e.text)
  return `<details class="box provenance"><summary>Reproduction coverage &amp; freshness · ${revision.slice(0, 8)}</summary><div class="pad">
  <p>Compared ${refresh.compared} steps on ${esc(refresh.verifiedAt.slice(0, 10))} · <a class="textlink" href="${esc(refresh.compare)}">${refresh.changedPaths} changed paths ↗</a> · <a class="textlink" href="${esc(refresh.previousProof.recording)}">Previous recording ↗</a></p>
  <button type="button" class="outline" id="freshness">Check upstream</button> <span id="latest-result" role="status"></span>
  ${reports
    .map((e) => {
      const r = JSON.parse(e.text),
        n = r.counts
      return `<p><a class="textlink" href="https://github.com/${owner}/${id}-factory/blob/${revision}/${e.path}">${esc(r.profile)} ↗</a> · <a class="textlink" href="https://github.com/${esc(r.upstream)}/tree/${esc(r.revision)}">${esc(r.upstream)}@${esc(r.revision.slice(0, 8))}</a> · ${n.identical} of ${n.upstream} upstream paths byte-identical · ${r.behavior.passed ? "Behavior passed" : "Behavior unverified"} · ${r.repeat.passed ? "Repeat passed" : "Repeat unverified"}<br>
    ${n.generated} generated · ${n.reused} reused · ${n.copied} copied · ${n.missing} missing · ${n.divergent} divergent · ${n.additional} additional</p>`
    })
    .join("")}
  <p>Each report covers its named profile. A module check covers only the listed files.</p></div></details>`
}

function bindFreshness(id) {
  const { owner, revision } = recordings[id]
  const button = get("#freshness")
  const result = get("#latest-result")
  const repo = owner + "/" + id + "-factory"
  if (!button) return
  if (window.localFactory) {
    button.hidden = true
    result.innerHTML = `<a class="textlink" href="https://github.com/${repo}/compare/${revision}...main">Compare with latest on GitHub ↗</a>`
    return
  }
  button.onclick = async () => {
    button.disabled = true
    result.textContent = "Checking public main…"
    const diffUrl = "https://github.com/" + repo + "/compare/" + revision + "...main"
    try {
      const response = await fetch("https://api.github.com/repos/" + repo + "/commits/main", {
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(10000)
      })
      if (!response.ok) throw Error()
      const { sha } = await response.json()
      if (!/^[0-9a-f]{40}$/.test(sha)) throw Error()
      result.innerHTML = `Checked ${esc(new Date().toLocaleString())} · ${sha === revision ? "Current" : `Main is ${sha.slice(0, 8)} · <a class="textlink" href="${diffUrl}">Compare revisions ↗</a>`}`
    } catch {
      result.innerHTML = `Couldn’t verify main. <a class="textlink" href="${diffUrl}">Compare on GitHub ↗</a>`
    } finally {
      button.disabled = false
    }
  }
}
