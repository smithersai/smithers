const repoLink = "https://github.com/smithersai/smithers"
const repoRoutes = ["cold", "warm", "direct", "repair", "target"]
const repoLabels = ["First build", "Run again", "Direct imports", "Follow helpers", "Index by test"]
const repoRoute = (key) => "#smithers/repository/" + key

function repoInvitation() {
  return `<a class="repo-invite" href="${repoRoute("cold")}" data-focus="real-repo">
    ${icon("branch")}<span><b>Try this on smithersai/smithers</b> <span>Change a CI rule and trace the missing inputs.</span></span>
    ${icon("arrow")}</a>`
}

function recipeDiff(stack, base) {
  const text = (value) => JSON.stringify(value, null, 2) + "\n"
  const change = diff(text(archive.repository.stack), text(stack))
  if (!change.adds && !change.dels) return ""
  const path = ".smithers/flows/factory/stack.json"
  return `<details open class="repo-manifest"><summary>Files changed
    <code>${path}</code><span>+${change.adds}</span><span>−${change.dels}</span></summary>
    <div class="repo-hunk" aria-label="Recipe changes from Git">${change.body}</div>
    <a href="${repoLink}/blob/${base}/${path}">View original at ${base.slice(0, 8)} ↗</a>
  </details>`
}

function repoLesson(step) {
  const { base, proof, runs } = archive.repository
  const key = repoRoutes.includes(step) ? step : "cold"
  const result = repositoryReplay.replay(archive.repository, key)
  const { run, rows, complete } = result
  const broken = rows.at(-1).missing
  const count = Object.values(archive.repository.expected).flat().length
  const stories = {
    cold: [
      "Which tests need to run?",
      `Four rules find ${count} inputs across Smithers. A fifth turns them into a lookup table. Run the same recipe twice to see what the factory can reuse.`,
      "Run unchanged",
      "warm"
    ],
    warm: [
      "Same inputs, same five outputs.",
      "Smithers Flows reused every output. CI still checked the files. Now try a simpler rule that reads only the imports in the migration tests.",
      "Try direct imports",
      "direct"
    ],
    direct: [
      `${broken.length} inputs went missing.`,
      "The tests call helpers that load other files. Direct imports miss those dependencies. The factory stopped before writing an incomplete impact map.",
      "Follow helper imports",
      "repair"
    ],
    repair: [
      "The rule fixed the list.",
      "Follow imports through the helpers. Keep that instruction in mythical history so the next helper is picked up too. The repaired recipe reproduces the original files.",
      "Index by test instead",
      "target"
    ],
    target: [
      "One edit, one new output.",
      "Read the map in reverse. Start from a test and see every file it depends on. The four input lists stayed the same, so only the map needed rebuilding.",
      "Return to first build",
      "cold"
    ]
  }
  const [title, explanation, action, next] = stories[key]
  const hash = base.slice(0, 8)
  const link = repoLink + "/blob/" + base + "/"
  const status = complete ? "Passed" : "Stopped"
  const selected = key === "repair" || key === "direct" ? "migration" : "impact"
  const compact = (ms) => (ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(2) + " s")
  return `<section class="repo-case" data-run="${key}" aria-label="Smithers repository replay">
  <div class="identity"><h1>${icon("repo")}<a href="https://smithers.sh/smithersai">smithersai</a><span>/</span><a href="${repoLink}">smithers</a></h1>
  <a href="${repoLink}/tree/${base}" class="rev">Recorded · ${hash} ↗</a>
  <div class="edition-actions"><a href="#smithers/code" class="outline">Example factory</a>
  <button class="run-local" id="repo-local">${icon("terminal")}Run locally</button></div></div>
  <div class="box">
    <div class="repo-track" role="group" aria-label="Recorded MCP runs">${runs
      .map(
        ({ request }, i) =>
          `<a href="${repoRoute(request)}" data-focus="run-${request}" ${request === key ? 'aria-current="step"' : ""}><span>${i + 1}</span>${repoLabels[i]}</a>`
      )
      .join("")}</div>
    <div class="repo-story">
      <div><h2>${title}</h2><p>${explanation}</p></div>
      <a class="primary" data-focus="next-run" href="${repoRoute(next)}">${action} ${icon("arrow")}</a>
    </div>
    <div class="repo-meta"><b class="${complete ? "passed" : "failed"}">${status} · ${compact(run.ms)}</b>
    <span>${run.reused} of 5 reused</span><span>${run.ci ? "CI //:verify · " + run.ci.count + " files" : "CI skipped"}</span><span>Host recording · Git + MCP</span></div>
    ${recipeDiff(result.stack, base)}
  </div>
  <div class="repo-grid">
    <section><h3>Mythical history</h3><p class="repo-hint">Five rules in build order. Select one to see what it produced.</p>
    <div class="box">${result.stack.changes
      .map((c, i) => {
        const saved = run.rows[i]
        const label = !saved
          ? "Skipped"
          : !complete && i === rows.length - 1
            ? "Failed"
            : saved.reused
              ? "Reused"
              : "Built"
        return `<button class="repo-rule" data-rule="${c.id}" ${saved ? "" : "disabled"} aria-pressed="${c.id === selected}">
        <span><strong>${esc(c.title)}</strong><code>${esc(c.spec)}${saved ? " · v" + saved.rev : ""}</code></span><small>${label}</small></button>`
      })
      .join("")}</div>
    <div class="repo-actions"><button class="outline" data-download="stack" disabled>${icon("download")}Recipe</button>
    ${complete ? `<button class="outline" data-download="files" disabled>${icon("download")}Output .tar</button>` : ""}</div>
    <div class="repo-hint" id="repo-status" role="status">Checking output hashes in your browser…</div></section>
    <section class="repo-output box" aria-label="Generated file"></section>
  </div>
  <details class="box repo-proof"><summary>${complete ? "Git tree matched · 4 rebuilt sections in 3 files" : "Why verification stopped"} ${icon("down")}</summary>
    <p>${complete ? `The host replaced four input declarations, left all other bytes intact and compared the resulting Git tree with <a href="${repoLink}/commit/${base}">${hash}</a>. The check covers those declarations and the five generated files. It does not rebuild every package in Smithers.` : "Migration inputs differed from the tracked declaration. No impact map, tree comparison or CI receipt was produced for this run."}</p>
    ${
      complete
        ? `<code>Original  ${proof.expected}<br>Rebuilt   ${proof.actual}</code>
    ${proof.files.map((file) => `<p><a href="${link}${file.path}">${file.path} ↗</a> · ${file.bytes.toLocaleString("en-US")} bytes</p>`).join("")}`
        : ""
    }
    <p>The browser reruns the generator on recorded references and compares SHA-256 hashes. Timings, cache hits and Git checks come from the recorded host.</p>
    <button class="outline" data-download="receipt">Download recording</button>
  </details>
  <dialog id="repo-command" aria-labelledby="repo-how"><div class="bar"><b id="repo-how">Reproduce on Git · ${hash}</b><button class="outline">Close</button></div><div class="pad">
    <p>Save this recipe as <code>stack.json</code> in a fresh directory. Review it, then run these commands there with Git and Node 24+. The commands install the local reviewer from <a href="${repoLink}/tree/${reviewerCommit}">${reviewerCommit.slice(0, 8)}</a> with npm, then switch to the recorded inputs.</p>
    <pre>${esc(repoCommands(base))}</pre>
    <p>${complete ? "The build checks eight files. Run it again to inspect cache reuse." : "This recipe intentionally fails the migration check. In the local workspace, amend migration to collect transitive and rebuild."} Open the printed private link. Compare the recipe in <b>Outputs → Files changed</b>. Accept each revision to download a Git patch.</p>
    <button class="primary" data-download="stack" disabled>Save stack.json</button> <button class="outline" id="repo-copy">Copy commands</button>
  </div></dialog></section>`
}

// Install a reviewed host separately from the recording's immutable input tree.
const reviewerCommit = "bbb722249ce3be9b65c3744c07c5e6af4dcec9b6"

function repoCommands(base) {
  return `(
set -e
test -s stack.json || { echo "Save stack.json here first"; exit 1; }
mkdir smithers
cd smithers
git init
git remote add origin ${repoLink}.git
git fetch --depth=1 origin ${reviewerCommit}
git checkout --detach FETCH_HEAD
node apps/mvp/scripts/factory/setup.mjs ../factory-host
git fetch --depth=1 origin ${base}
git checkout --detach FETCH_HEAD
node ../factory-host/factory.mjs --stack ../stack.json build || echo "Check the run in Actions"
node ../factory-host/factory.mjs serve
)`
}

async function bindLesson() {
  const node = get(".repo-case")
  const find = (selector) => node.querySelector(selector)
  const packet = archive.repository
  const key = node.dataset.run
  const result = repositoryReplay.replay(packet, key)
  const { run, rows, stack, complete } = result
  const reference = repositoryReplay.replay(packet, key === "repair" ? "direct" : "cold")
  const link = repoLink + "/blob/" + packet.base + "/"
  function pick(id) {
    for (const el of node.querySelectorAll("[data-rule]"))
      el.setAttribute("aria-pressed", String(el.dataset.rule === id))
    const { recipe, body, missing } = rows.find((row) => row.recipe.id === id)
    const previous = reference.rows.find((row) => row.recipe.id === id)
    const changed = previous && previous.body !== body
    const file = run.rows.find((row) => row.id === id)
    const commit = recipe.commits?.[0]
    const indicator = missing.length
      ? `<div class="repo-alert">${missing.length} missing · build blocked</div>`
      : key === "repair" && changed
        ? `<div class="repo-restored">All ${packet.expected[id].length} required inputs present</div>`
        : ""
    const before = changed ? previous.body : body
    const patch = diff(before, body)
    const map = id === "impact" ? JSON.parse(body.slice(body.indexOf(" = ") + 3)) : null
    const entries = map && Object.keys(map)
    const reverse = recipe.spec === "index by target"
    const lookup = map
      ? `<div class="repo-lookup">
      <label>${reverse ? "Which inputs does this test read?" : "Which test runs if this file changes?"}
      <select id="repo-lookup">${entries.map((path) => `<option>${esc(path)}</option>`).join("")}</select></label>
      <output for="repo-lookup"></output></div>`
      : ""
    find(".repo-output").innerHTML = `<div class="bar"><b>${icon("file")}${esc(recipe.output)}</b>
      <span>${file.bytes.toLocaleString("en-US")} bytes</span></div>
      <div class="repo-reason">${esc(recipe.summary)}
      ${recipe.witness ? `<a href="${link}${esc(recipe.witness)}">Declaration ↗</a>` : ""}
      ${commit ? `<a href="${repoLink}/commit/${esc(commit)}">Original fix ↗</a>` : ""}</div>
      ${indicator}${lookup}
      ${changed ? `<div class="modes"><span>${esc(previous.recipe.spec)} → ${esc(recipe.spec)}</span><button class="outline" id="repo-diff" aria-pressed="true">Show file</button></div>` : ""}
      <div class="source" tabindex="0" aria-label="Generated source">${patch.body}</div>
      <details class="hashes"><summary>Input and output hashes</summary>Host input<code>${file.input}</code>SHA-256<code>${file.digest}</code></details>`
    if (map) {
      const select = find("#repo-lookup")
      const lookup = () => {
        const paths = map[select.value]
        find(".repo-lookup output").innerHTML = paths
          .map((path) => (reverse ? `<a href="${link}${esc(path)}">${esc(path)} ↗</a>` : `<code>${esc(path)}</code>`))
          .join("")
      }
      select.onchange = lookup
      lookup()
    }
    if (changed)
      find("#repo-diff").onclick = (event) => {
        const button = event.currentTarget
        const showDiff = button.getAttribute("aria-pressed") !== "true"
        button.setAttribute("aria-pressed", String(showDiff))
        button.textContent = showDiff ? "Show file" : "Show diff"
        find(".source").innerHTML = showDiff ? patch.body : diff(body, body).body
      }
  }
  for (const button of node.querySelectorAll("[data-rule]")) button.onclick = () => pick(button.dataset.rule)
  pick(find('[data-rule][aria-pressed="true"]').dataset.rule)
  const modal = find("#repo-command")
  find("#repo-local").onclick = () => modal.showModal()
  find("#repo-command .bar button").onclick = () => modal.close()
  find("#repo-copy").onclick = async (event) => {
    const button = event.currentTarget
    try {
      await navigator.clipboard.writeText(repoCommands(packet.base))
      button.textContent = "Copied"
    } catch {
      window.getSelection().selectAllChildren(find("#repo-command pre"))
      button.textContent = "Select and copy manually"
    }
  }
  find('[data-download="receipt"]').onclick = () => saveWorkshop("smithers-repository.json", packet)
  const status = find("#repo-status")
  try {
    await repositoryReplay.checkBytes(result)
    if (!node.isConnected) return
    status.textContent = `Browser replay · ${rows.length} of ${rows.length} output hashes match the ${complete ? "passing" : "failed"} run.`
    for (const button of node.querySelectorAll('[data-download="stack"]')) {
      button.disabled = false
      button.onclick = () => saveWorkshop("stack.json", stack)
    }
    if (complete) {
      const button = find('[data-download="files"]')
      button.disabled = false
      button.onclick = () => {
        const steps = rows.map(({ recipe, body }) => ({ path: recipe.output, text: body }))
        steps.push(
          { path: "stack.json", text: JSON.stringify(stack, null, 2) + "\n" },
          {
            path: "receipt.json",
            text: JSON.stringify({ base: packet.base, proof: packet.proof, run }, null, 2) + "\n"
          },
          {
            path: "README.md",
            text:
              "# Rebuild this Smithers recipe\n\nUse Git and Node 24+ in this folder.\n\n    " +
              repoCommands(packet.base).replaceAll("\n", "\n    ") +
              "\n"
          }
        )
        saveWorkshop("smithers-" + key + ".tar", pack(steps, archive.repositoryLicense))
      }
    }
  } catch (error) {
    status.textContent = "Browser verification unavailable. Downloads disabled. " + error.message
  }
}
