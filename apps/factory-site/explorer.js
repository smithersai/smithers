// The site builder embeds this client and its two public recordings in one document.
const { recordings, style, scene, plates, mark: logo } = archive
const host = document.querySelector("#projects")
const root = host.attachShadow({ mode: "open" })
const guide = document.querySelector(".page")
const guideTitle = "Smithers Factory · Apron walkthrough and guide"
const favicon = document.querySelector("link[rel=icon]")
const paperIcon = favicon.href
document.querySelector("#open-projects").hidden = false
const products = {
  tevm: {
    name: "TEVM",
    profiles: ["Memory client", "Effect service"],
    headline: "One client, two runtimes",
    story:
      "Give the same local Ethereum client an injectable Effect service. The state and RPC code stay the same. Compare the brief, test and entry point that change.",
    history:
      "Keep the snapshot and rollback rules. Change how a request reaches the node. A new entry point supplies the Effect service while the existing RPC dispatcher still handles the call."
  },
  smithers: {
    name: "Smithers",
    profiles: ["Parallel graph", "Serial graph"],
    headline: "One graph, one worker",
    story:
      "Switch from four workers to one. The workflow still produces the same sum and reuses every task on its second run. See where the scheduler changes.",
    history:
      "Keep graph validation and the recovery journal. Change just the scheduler’s concurrency rule. A new test checks that two independent tasks never overlap."
  }
}
const paths = {
  code: "m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16",
  issues: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  pulls:
    "M6 8v8M4 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0M16 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0M18 16V9q0-3-3-3h-3m3-3-3 3 3 3",
  actions: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 8l6 4-6 4z",
  clock: "M3 12a9 9 0 1 1 2 6m-2-11v5h5m4-5v5l3 2",
  branch: "M6 3v13m-2 2a2 2 0 1 0 4 0 2 2 0 1 0-4 0M16 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M18 8q0 5-6 5t-6 3",
  folder: "M2 7V5Q2 4 3 4h6l2 3h10q1 0 1 1v11q0 1-1 1H3q-1 0-1-1V7h20",
  compare:
    "M6 6v10m0 0-3-3m3 3 3-3M18 18V8m0 0-3 3m3-3 3 3M4 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M16 20a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  files: "m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16",
  history: "m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  checks: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0m-14 0 3 3 5-6",
  moon: "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  down: "m6 9 6 6 6-6",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  terminal: "m4 5 7 7-7 7m9 0h7",
  file: "M5 2h9l5 5v15H5zM14 2v6h5M9 13h6m-6 4h4",
  repo: "M4 20V5q0-2 2-2h14v18H6a2 2 0 1 1 0-4h14M9 3v7l2-2 2 2V3",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0m-2 6 6 6",
  download: "M12 2v13m-5-5 5 5 5-5M4 16v5h16v-5"
}
const icon = (id) =>
  `<svg class="ico" width="16" height="16" fill="${id === "folder" ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[id]}"/></svg>`
const esc = (s) =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
const get = (selector) => root.querySelector(selector)
let folded = false
const systemTheme = matchMedia("(prefers-color-scheme: dark)")
let followSystem = true
let dark = systemTheme.matches
try {
  folded = localStorage.factoryCompact === "true"
  followSystem = localStorage.factoryNight === undefined
  if (!followSystem) dark = localStorage.factoryNight === "true"
} catch {}

// Preserve the current dialog, selection and scroll position when the OS changes.
function setDark(value) {
  dark = value
  document.documentElement.dataset.theme = dark ? "dark" : "light"
  host.classList.toggle("night", dark)
  const toggle = get('[data-focus="theme"]')
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(dark))
    toggle.innerHTML = icon(dark ? "sun" : "moon")
  }
}
setDark(dark)
systemTheme.addEventListener("change", (event) => {
  if (followSystem) setDark(event.matches)
})
const encoder = new TextEncoder()
async function verify(steps) {
  for (const step of steps) {
    const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(step.text))
    const hex = Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("")
    if (hex !== step.sha256) throw Error("File mismatch in " + step.path)
  }
}

// POSIX ustar for the small UTF-8 workspace. Only the allowlisted paths from
// the build are written, in the same order as the recorded actions.
function pack(steps, license) {
  const parts = []
  for (const { path, text } of [...steps, { path: "LICENSE", text: license }]) {
    const data = encoder.encode(text)
    const header = new Uint8Array(512)
    const put = (offset, value) => header.set(encoder.encode(value), offset)
    put(0, path)
    put(100, "0000644")
    put(108, "0000000")
    put(116, "0000000")
    put(124, data.length.toString(8).padStart(11, "0"))
    put(136, "00000000000")
    put(148, "        0")
    put(257, "ustar")
    put(263, "00")
    put(
      148,
      header
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, "0") + "\0 "
    )
    parts.push(header, data, new Uint8Array((512 - (data.length % 512)) % 512))
  }
  return new Blob([...parts, new Uint8Array(1024)], { type: "application/x-tar" })
}

function diff(before, after) {
  const lines = (s) => s.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const a = lines(before),
    b = lines(after)
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? 1 + table[i + 1][j + 1] : Math.max(table[i + 1][j], table[i][j + 1])
  let i = 0,
    j = 0,
    adds = 0,
    dels = 0,
    body = ""
  while (i < a.length || j < b.length) {
    const same = a[i] === b[j]
    const minus = !same && (j === b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1]))
    const line = minus ? a[i] : b[j]
    if (!same) minus ? dels++ : adds++
    body += `<div class="line ${same ? "" : minus ? "del" : "ins"}"><i>${same || minus ? ++i : ""}</i><i>${minus ? "" : ++j}</i><span>${same ? " " : minus ? "−" : "+"}</span><code>${esc(line.replace(/\n$/, ""))}</code></div>`
    if (!line.endsWith("\n")) body += '<small class="end-marker">No newline at end of file</small>'
  }
  return { body, adds, dels }
}
paths.repository = paths.repo
paths.discovery = paths.search
paths.workshop = paths.branch
const tabs = {
  repository: "Smithers repo",
  discovery: "Workflows",
  workshop: "Changes",
  issues: "Issues",
  code: "Code",
  history: "Mythical history",
  checks: "Factory",
  files: "Outputs",
  compare: "Compare"
}
const demo = (id, value) =>
  id === "tevm"
    ? `Chain ID       ${value.chainId}\nSet balance    ${value.balance}\nAfter revert   ${value.restored}`
    : value.map((pass, i) => `Run ${i + 1}   sum = ${pass.values.sum}   ${pass.hits} reused`).join("\n")
function show() {
  try {
    render()
  } catch (error) {
    host.hidden = false
    guide.hidden = true
    root.innerHTML =
      '<p>Couldn’t display this snapshot. Open the repository on GitHub.</p><a href="https://github.com/evmts/tevm-factory">TEVM</a> · <a href="https://github.com/smithersai/smithers-factory">Smithers</a>'
    console.error(error)
  }
}
function render() {
  const [slug, section, step] = location.hash.slice(1).split("/")
  const id = !slug || slug === "projects" ? archive.defaultProject : slug
  const visible = Object.hasOwn(products, id)
  host.hidden = !visible
  guide.hidden = visible
  favicon.href = visible ? logo : paperIcon
  if (!visible) {
    document.title = guideTitle
    const anchor = document.getElementById(slug)
    if (anchor) anchor.scrollIntoView()
    return
  }
  const view = Object.hasOwn(tabs, section) && (section !== "repository" || id === "smithers") ? section : "code"
  const { owner, revision, variants, license } = recordings[id]
  const product = products[id]
  const [base, alt] = variants
  const url = "https://github.com/" + owner + "/" + id + "-factory"
  const pin = url + "/tree/" + revision
  const pairs = base.steps.map((a, i) => {
    const b = alt.steps[i]
    return { a, b, bytes: a.sha256 !== b.sha256, keys: a.key !== b.key }
  })
  const changes = pairs.filter((x) => x.bytes || x.keys || x.a.path !== x.b.path)
  const count = pairs.length
  const different = pairs.filter((p) => p.bytes).length
  const sameKeys = pairs.filter((p) => !p.keys).length
  const rows = view === "compare" ? changes : pairs
  const current = rows.find((x) => x.a.id === step) ?? rows.find((x) => x.a.id === "integration") ?? rows[0]
  const focus = root.activeElement?.dataset.focus
  const route = (tab, s = "") => "#" + id + "/" + tab + (s ? "/" + s : "")
  const { a, b } = current
  const patch = view === "code" ? null : diff(a.text, b.text)
  document.title = product.name + " Factory · " + tabs[view] + " · Smithers"
  const checks = variants
    .map(
      ({ demo: result, checks, profile }, i) => `
    <section class="box"><div class="bar"><b>${product.profiles[i]}</b><a href="${pin}/products/${profile}.json">${profile}.json ↗</a></div>
    <div class="pad">${["Compilation", "Acceptance checks", checks.unit + " unit tests"].map((label) => `<p class="ok">${icon("checks")}${label} passed</p>`).join("")}
    <h3>Recorded output</h3><pre>${esc(demo(id, result))}</pre>
    <button class="outline save" data-save="${i}">${icon("download")}Download ${profile}.tar</button></div></section>`
    )
    .join("")
  const files = () => `
    <div class="workspace">
    <aside class="tree"><label class="find">${icon("search")}<input aria-label="Filter files" placeholder="Filter files" type="search"></label>
    <div class="paths">${rows.map(({ a: x, b: y, bytes, keys }) => `<a href="${route(view, x.id)}" data-focus="file-${x.id}" data-filter="${x.path} ${y.path}" ${x === a ? 'aria-current="page"' : ""}>${icon("file")}<span>${y.path}</span><small>${bytes ? "M" : keys ? "K" : "="}</small></a>`).join("")}</div>
    <p id="no-files" hidden>No matching files</p>
    <div class="receipt">${icon("checks")} <b>Both profiles passed</b></div>
    <small>${sameKeys} of ${count} input keys shared<br>${count - different} files identical by SHA-256</small>
    <a class="more" href="${route("workshop", "lab-outputs")}">Trace and edit outputs →</a>
    <a class="more" href="${route("checks")}">See checks and downloads →</a></aside>
    <section class="box viewer"><div class="bar"><b>${icon("file")}${a.path === b.path ? b.path : a.path + " → " + b.path}</b>
    <span class="numbers"><b>+${patch.adds}</b> <b>−${patch.dels}</b></span></div>
    <div class="modes"><div class="seg">${["Diff", base.profile, alt.profile].map((n, i) => `<button aria-pressed="${i === 0}" data-mode="${i}">${n}</button>`).join("")}</div>
    <button class="copy-src" data-copy="source">Copy ${alt.profile}</button></div>
    <div class="source" tabindex="0" aria-label="File contents">${patch.body}</div>
    <details class="hashes"><summary>Build evidence · ${current.keys ? "New input key" : "Same input key"} · ${current.bytes ? "Different bytes" : "Identical bytes"}</summary>
    ${[a, b].map((s, i) => `<h4>${product.profiles[i]}</h4>Step key<code>${s.key}</code>SHA-256<code>${s.sha256}</code>`).join("")}</details></section></div>`
  const history = `<div class="box pad lesson"><h2>What would you keep if you built it again?</h2>
    <p>Git keeps the commits as they happened. Mythical history is the shorter recipe you’d write with hindsight. Keep editing the recipe and check each new version against the behavior you care about.</p>
    <p>${product.history}</p>
    <div class="trail">${["Write the brief", "Generate", "Build", "Verify", "Inspect files"].map((label, i) => `<a href="${[route("compare", "integration-doc"), pin + "/Factory.vibe", route("compare", "integration"), route("checks"), route("files")][i]}">${plates[i]}${label}</a>`).join("")}</div>
    <p><a class="primary" href="${route("workshop")}">Edit or simplify this recipe →</a></p><h3>Recorded build order</h3>${pairs.map(({ a: x, b: y, keys }, i) => `<a class="task" href="${route("files", x.id)}"><code>${String(i + 1).padStart(2, "0")}</code><b>${x.id}</b><span>${y.path}</span><small>${keys ? "Key changed" : "Shared"}</small></a>`).join("")}</div>`
  const command = `git clone ${url}.git\ncd ${id}-factory\ngit checkout --detach ${revision}\nbun install --frozen-lockfile --ignore-scripts\nbun run compile\nnode tools/explorer.mjs`
  const intro = `    <section class="myth-intro${folded ? " folded" : ""}"><div><h2>${view === "code" ? 'Mythical <span>history<svg viewBox="0 0 100 12" aria-hidden="true"><path d="M2 8Q34-1 96 3Q100 4 98 7Q54 5 4 11Q1 11 2 8Z"/></svg></span>' : product.headline}</h2>
    <p>${view === "code" ? "Git records how you built it. Mythical history is how you’d build it again, knowing what you know now. Turn a fix into a rule that agents can rerun as the code changes." : product.story}</p><div class="row intro-links"><a class="textlink" href="${route(view === "history" ? "compare" : "history")}">${view === "history" ? "Compare files" : "Explore the rules"} ${icon("arrow")}</a>${view === "code" ? `<a class="textlink" href="${route("compare")}">${icon("compare")}Compare two builds</a>` : '<a class="textlink" href="#docs">Factory guide</a>'}</div></div>${scene}
    <button data-focus="compact" class="fold-intro" aria-expanded="${!folded}" aria-label="Introduction">${icon("down")}</button></section>
`
  root.innerHTML = `<style>${style}</style>
  <header class="repohead"><div class="mast">
    <a href="https://smithers.sh" class="word"><img src="${logo}" alt="Smithers" width="34" height="34">Factory</a>
    <smithers-products current="factory"></smithers-products>
    <div class="chooser" aria-label="Factories">${Object.entries(products)
      .map(
        ([key, p]) =>
          `<a href="${location.hostname === "factory.smithers.sh" ? "/" + key : "#" + key}" data-focus="${key}" ${id === key ? 'aria-current="true"' : ""}>${icon("repo")}${p.name}</a>`
      )
      .join("")}</div>
    <div class="utilities"><a href="#main">Apron example</a><a href="#docs">Docs</a>
    <button class="tiny" data-focus="theme" aria-label="Dark mode" aria-pressed="${dark}">${icon(dark ? "sun" : "moon")}</button></div>
  </div><nav aria-label="Factory views">${Object.entries({
    code: tabs.code,
    ...(id === "smithers" ? { repository: tabs.repository } : {}),
    issues: tabs.issues,
    pulls: "Pull requests ↗",
    workshop: tabs.workshop,
    history: tabs.history,
    actions: "Actions ↗",
    checks: tabs.checks,
    files: tabs.files,
    compare: tabs.compare,
    discovery: tabs.discovery
  })
    .map(
      ([tab, name]) =>
        `<a href="${Object.hasOwn(tabs, tab) ? route(tab) : url + "/" + tab}" data-focus="nav-${tab}" ${tab === view ? 'aria-current="page"' : ""}>${icon(tab)}${name}${tab === "compare" || tab === "files" ? '<span class="num">' + (tab === "compare" ? changes.length : count) + "</span>" : ""}</a>`
    )
    .join("")}</nav></header>
  <main class="sheet">
  ${view === "repository" ? repoLesson(step) : `
    <div class="identity"><h1>${icon("repo")}<a href="https://smithers.sh/${owner}">${owner}</a><span>/</span><a href="${route("code")}">${id}-factory</a></h1>
    <a href="${pin}" class="rev" title="View the recorded revision on GitHub">Recorded · ${revision.slice(0, 8)} ↗</a>
    <div class="edition-actions">${view === "workshop" ? "" : `<a class="primary" href="${route("workshop")}">${icon("branch")}Edit &amp; rebuild</a>`}
    <button class="run-local" id="run-local">${icon("terminal")}Run locally</button></div></div>
    ${id === "smithers" && (view === "code" || view === "history") ? repoInvitation() : ""}
    ${
      view === "workshop" || view === "issues"
        ? workshopView()
        : view === "discovery"
          ? discoveryView(id)
          : view === "code"
            ? repositoryView({ id, step, url, revision, route, intro, count, different })
            : `${intro}
    <div class="summaryline"><div class="pair"><b>${product.profiles[0]}</b>${icon("arrow")}<b>${product.profiles[1]}</b></div>
    <span>${different} files changed · ${count - different} unchanged</span>
    <button class="outline" id="verify">${icon("checks")}Check hashes</button></div>
    <div role="status" id="message"></div>
    ${view === "history" ? history : view === "checks" ? '<div class="results">' + checks + "</div>" : files()}
`
    }
    ${proofPanel(id)}<div class="credits"><span>Recorded examples · Each profile replayed ${count} steps from saved outputs. <a href="${url}/blob/${revision}/README.md">Scope ↗</a></span><a href="#main">Apron walkthrough</a><a href="#docs">Documentation</a><a href="https://factory.smithers.sh/smithersai/vibelang/-/factory">VibeLang dashboard ↗</a><a href="https://smithers.sh/brand">Brand</a></div>
  `}
  </main>
  <dialog id="local" aria-labelledby="local-title"><div class="bar"><b id="local-title">Rebuild ${product.name} locally</b><button class="outline" id="dismiss">Close</button></div>
  <div class="pad"><p>Use Node 24 and Bun 1.4.5 in a new folder. Review the repository first. These commands build both examples and run their checks locally, with no model calls.</p>
  <pre id="commands">${esc(command)}</pre><button class="primary" data-copy="commands">Copy commands</button>
  <p>The last line prints the new comparison file. See reproduction coverage for the scope of the larger profiles.</p></div></dialog>`
  if (focus) get('[data-focus="' + focus + '"]')?.focus({ preventScroll: true })
  get('[data-focus="theme"]').onclick = () => {
    followSystem = false
    setDark(!dark)
    try {
      localStorage.factoryNight = dark
    } catch {}
  }
  bindRepository()
  bindDiscovery()
  const selectedTab = get("nav [aria-current]")
  if (selectedTab)
    selectedTab.parentElement.scrollLeft = Math.max(
      0,
      selectedTab.offsetLeft - selectedTab.parentElement.clientWidth + selectedTab.offsetWidth + 18
    )
  if (view === "repository") return void bindLesson()
  if (view === "workshop" || view === "issues") bindWorkshop(id, step, view)
  bindFreshness(id)
  const compact = get('[data-focus="compact"]')
  if (compact)
    compact.onclick = () => {
      folded = !folded
      try {
        localStorage.factoryCompact = folded
      } catch {}
      show()
    }
  get("#run-local").onclick = () => get("#local").showModal()
  get("#dismiss").onclick = () => get("#local").close()
  const message = get("#message")
  for (const control of root.querySelectorAll("#verify,.save")) {
    control.onclick = async () => {
      const n = control.dataset.save
      control.disabled = true
      try {
        const targets = n === undefined ? variants : [variants[n]]
        const steps = targets.flatMap((v) => v.steps)
        await verify(steps)
        message.textContent = steps.length + " of " + steps.length + " SHA-256 hashes match this recording."
        if (n !== undefined) {
          const a = document.createElement("a")
          a.href = URL.createObjectURL(pack(steps, license))
          a.download = id + "-" + variants[n].profile + ".tar"
          a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 30000)
        }
      } catch (e) {
        message.textContent = "Verification failed. " + e.message
      } finally {
        control.disabled = false
      }
    }
  }
  let source = b.text
  for (const control of root.querySelectorAll("[data-copy]"))
    control.onclick = async () => {
      const local = control.dataset.copy === "commands"
      try {
        await navigator.clipboard.writeText(local ? command : source)
        control.textContent = "Copied"
      } catch {
        control.textContent = "Select and copy manually"
        if (!local) get('[data-mode="' + (source === a.text ? 1 : 2) + '"]').click()
      }
    }
  for (const control of root.querySelectorAll("[data-mode]"))
    control.onclick = () => {
      const index = Number(control.dataset.mode)
      source = index === 1 ? a.text : b.text
      for (const c of root.querySelectorAll("[data-mode]")) c.setAttribute("aria-pressed", String(c === control))
      get(".source").innerHTML = index === 0 ? patch.body : diff(source, source).body
      get(".copy-src").textContent = "Copy " + (index === 1 ? base : alt).profile
    }
  const filter = get(".find input")
  if (filter)
    filter.oninput = () => {
      for (const link of root.querySelectorAll("[data-filter]"))
        link.hidden = !link.dataset.filter.includes(filter.value.trim().toLowerCase())
      get("#no-files").hidden = !!get("[data-filter]:not([hidden])")
    }
}
window.addEventListener("hashchange", () => {
  show()
  if (!host.hidden) {
    const selected = get(".paths [aria-current]")
    if (selected) selected.scrollIntoView({ block: "nearest" })
    if (get(".repo-layout") || !location.hash.split("/")[2]) window.scrollTo(0, 0)
  }
})
show()
