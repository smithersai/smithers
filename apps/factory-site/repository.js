// Render the reviewed Git tree separately from the recorded generated outputs.
function repositoryView({ id, step, url, revision, route, intro, count, different }) {
  const { entries, commits } = archive.trees[id]
  const current = entries.find((e) => encodeURIComponent(e.path) === step)
  const path = current?.path || ""
  const parent = (p) => p.split("/").slice(0, -1).join("/")
  const browse = (p) => route("code", encodeURIComponent(p))
  const blob = (p) => url + "/blob/" + revision + "/" + p
  const commit = (hash) => url + "/commit/" + hash
  const hash = current?.commit || revision
  const last = commits[hash]
  const fileLink = (e, label) => {
    const directory = e.bytes === undefined
    const external = !directory && e.text === undefined
    return `<a class="${directory ? "dir" : "blob"}" href="${external ? blob(e.path) : browse(e.path)}">${icon(directory ? "folder" : "file")}<span>${esc(label)}${external ? " ↗" : ""}</span></a>`
  }
  const crumbs = path
    .split("/")
    .map((part, i, parts) =>
      i === parts.length - 1
        ? esc(part)
        : `<a class="textlink" href="${browse(parts.slice(0, i + 1).join("/"))}">${esc(part)}</a>`
    )
    .join(" / ")
  const tools = `<div class="source-tools row spread">
    <div class="row"><a class="outline branchbtn" href="${url}/branches" title="Browse branches on GitHub">${icon("branch")}main ↗</a>
    <a class="pinhash" href="${commit(revision)}" title="Recorded revision">${revision.slice(0, 7)}</a></div>
    <div class="row"><button class="outline gofile">${icon("search")}Go to file <kbd>t</kbd></button>
    <details class="clone"><summary class="primary">${icon("files")}Code${icon("down")}</summary>
      <div class="box"><b>Clone with HTTPS</b><input readonly aria-label="Clone URL" value="${url}.git">
      <a href="${url}/archive/${revision}.zip">${icon("download")} Download ZIP</a><a href="${url}">${icon("repo")} Open on GitHub ↗</a></div>
    </details></div></div>
    <dialog id="finder" aria-label="Go to file"><div class="bar"><input type="search" placeholder="Go to file" aria-label="File name"><form method="dialog"><button class="outline">Close</button></form></div>
    <div class="matches">${entries
      .filter((e) => e.bytes !== undefined)
      .map((e) => fileLink(e, e.path))
      .join("")}<p hidden>No files found</p></div></dialog>`
  const children = entries
    .filter((e) => parent(e.path) === path)
    .sort((a, b) => Number(a.bytes !== undefined) - Number(b.bytes !== undefined))
  const tree = `${path ? `<a class="uplink" href="${browse(parent(path))}">← ..</a>` : ""}
    ${children
      .map((e) => {
        const change = commits[e.commit]
        return `<div class="source-row">${fileLink(e, e.path.split("/").at(-1))}
        <a class="subject" href="${commit(e.commit)}" title="${esc(change.subject)}">${esc(change.subject)}</a><small>${change.date}</small></div>`
      })
      .join("")}`
  const file =
    current?.bytes === undefined
      ? tree
      : `<div class="bar">${current.bytes} bytes<a href="${blob(path)}">View on GitHub ↗</a></div>
    ${current.text === undefined ? "" : `<div class="source-code" tabindex="0"><pre>${esc(current.text)}</pre></div>`}`
  return `<div class="repo-layout ${path ? "nested" : ""}"><div class="repo-main">${tools}
    ${path ? `<div class="pathline"><a class="textlink" href="${browse("")}">${id}-factory</a> / ${crumbs}</div>` : intro}
    <div class="source-box"><div class="commitbar">
      <span class="author-mark" aria-hidden="true">${esc(last.author[0])}</span><b>${esc(last.author)}</b>
      <a class="latest" href="${commit(hash)}" title="${esc(last.subject)}">${esc(last.subject)}</a>
      <a class="sha" href="${commit(hash)}">${hash.slice(0, 7)}</a>
      <a class="historylink" href="${url}/commits/${revision}/${path}">${icon("clock")} Commits</a>
    </div>${file}</div></div>
    ${path ? "" : about()}</div>`

  function about() {
    const languages = { mjs: "JavaScript", ts: "TypeScript", vibe: "VibeLang" }
    const sizes = new Map()
    for (const e of entries) {
      const lang = languages[e.path.split(".").at(-1)]
      if (lang && e.bytes) sizes.set(lang, (sizes.get(lang) || 0) + e.bytes)
    }
    const total = [...sizes.values()].reduce((a, b) => a + b, 0)
    const breakdown = [...sizes]
      .sort((a, b) => b[1] - a[1])
      .map(([name, size], i) => ({ name, percent: (100 * size) / total, color: ["#6287e8", "#a288ee", "#ffcd39"][i] }))
    const stages = [
      browse("products/default.json"),
      browse("prompts"),
      browse("Factory.vibe"),
      route("checks"),
      route("files")
    ]
    const about =
      id === "tevm"
        ? "Build a local Ethereum client. Switch from an in-memory client to an Effect service while keeping the same state and RPC behavior."
        : "Build a workflow engine. Compare parallel and serial scheduling, then see how the second run reuses completed tasks."
    return `<aside class="repo-info"><section><h2>About</h2><p>${about}</p>
      <a href="${browse("README.md")}">${icon("repo")}Readme</a>
      <a href="${browse("LICENSE")}">${icon("file")}MIT license</a>
      <a href="https://smithers.sh/${recordings[id].owner}/${id}">${icon("terminal")}Target repository ↗</a><a href="${url}/activity">${icon("clock")}Activity ↗</a></section>
    <section class="factory-info"><h2><a href="${route("checks")}">Factory ›</a>
      <a class="repo-status Passing" href="${route("checks")}">${icon("checks")}Checks passed</a></h2>
      <div class="stage-strip" role="group" aria-label="Factory stages">${[
        "Spec",
        "Generate",
        "Build",
        "Verify",
        "Outputs"
      ]
        .map((name, i) => `<a href="${stages[i]}">${plates[i]}<span>${name}</span></a>`)
        .join("<i></i>")}</div>
      <a href="${route("history")}">${icon("history")}${count} steps per build</a>
      <a href="${route("compare")}">${icon("compare")}${different} changed files · ${count - different} unchanged</a>
      <a class="outline runbutton" href="${route("checks")}">${icon("checks")}View recorded checks</a></section>
    <section><h2>Languages</h2><div class="langbar">${breakdown.map((l) => `<i style="width:${l.percent}%;background:${l.color}"></i>`).join("")}</div>
    <div class="langlist">${breakdown.map((l) => `<span><i style="background:${l.color}"></i>${l.name} <small>${l.percent.toFixed(1)}%</small></span>`).join("")}</div></section></aside>`
  }
}

function bindRepository() {
  const finder = get("#finder")
  if (!finder) return
  const input = finder.querySelector("input")
  get(".gofile").onclick = () => {
    finder.showModal()
    input.focus()
    input.select()
  }
  input.oninput = () => {
    for (const link of finder.querySelectorAll("a"))
      link.hidden = !link.textContent.toLowerCase().includes(input.value.trim().toLowerCase())
    finder.querySelector("p").hidden = !!finder.querySelector("a:not([hidden])")
  }
  input.onkeydown = (event) => {
    if (event.key === "Enter") finder.querySelector("a:not([hidden])")?.click()
  }
  finder.onclick = (event) => {
    if (event.target.closest("a")) finder.close()
  }
  get(".clone input").onclick = (event) => event.target.select()
}
window.addEventListener("keydown", (event) => {
  if (host.hidden || event.metaKey || event.ctrlKey || event.altKey || get("dialog[open]")) return
  if (event.key === "Escape" && get(".clone")) get(".clone").open = false
  if (event.key === "t" && get(".gofile") && root.activeElement?.tagName !== "INPUT") {
    event.preventDefault()
    get(".gofile").click()
  }
})
