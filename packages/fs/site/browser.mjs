import { Storage } from "./storage.mjs"
import { button, disclosure, el, empty, fileRow, input, selector, storageMeter } from "./controls.mjs"

// A local browser workspace. File handles, edits and branches live only in this tab.
// WorkOS identity is never sent to GitHub or exchanged for a Cloud permission.
export function mount(root) {
  const home = el("div", "", "desk")
  const welcome = el("h2", "Your workspace")
  const local = el("input")
  local.type = "file"
  local.multiple = true
  local.setAttribute("webkitdirectory", "")
  local.hidden = true
  const form = el("form")
  const repo = input("Public GitHub repository", { placeholder: "owner/repository", required: true })
  const open = button("Open repo", null, "", { type: "submit" })
  form.append(repo, open)
  const notice = el("p")
  notice.setAttribute("role", "status")
  const advanced = disclosure("Advanced")
  advanced.classList.add("advanced")
  const githubLabel = el("label", "Public GitHub repository")
  repo.id = githubLabel.htmlFor = "github-repo"
  advanced.append(githubLabel, form,
    el("p", "Grove requests the file list and selected files directly from GitHub."))
  home.append(welcome, button("Choose a folder", () => local.click(), "choose-folder", { variant: "primary" }), local, advanced, notice)
  root.replaceChildren(home)

  const meter = document.querySelector("#storage")
  // An already-open page can lazy-load a newer editor after deployment.
  const status = meter?.querySelector('[role="status"]') ?? el("p")
  const showStorage = storageMeter(meter, status)

  let pendingRepo
  async function github(path, signal) {
    const response = await fetch("https://api.github.com/repos/" + path, { credentials: "omit", referrerPolicy: "no-referrer", signal })
    if (!response.ok) throw new Error("GitHub couldn’t open that public repo or has reached its request limit.")
    return response.json()
  }
  form.onsubmit = async event => {
    event.preventDefault()
    const name = repo.value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "").replace(/\.git$/, "")
    if (!/^[\w.-]+\/[\w.-]+$/.test(name) || name.split("/").some(s => /^\.{1,2}$/.test(s))) {
      notice.textContent = "Enter a public repo as owner/repository."
      return
    }
    notice.textContent = "Reading the file tree…"
    open.disabled = true
    const request = new AbortController()
    pendingRepo = request
    try {
      const info = await github(name, request.signal)
      const branch = info.default_branch
      const data = await github(name + "/git/trees/" + encodeURIComponent(branch) + "?recursive=1", request.signal)
      if (request.signal.aborted) return
      if (data.truncated) throw new Error("This tree exceeds GitHub’s limit. Choose its local folder instead.")
      const files = new Map()
      for (const entry of data.tree) {
        if (entry.type !== "blob") continue
        files.set(entry.path, {
          size: entry.size, sha: entry.sha,
          async arrayBuffer() {
            const blob = await github(name + "/git/blobs/" + entry.sha)
            return Uint8Array.from(atob(blob.content), c => c.charCodeAt(0)).buffer
          }
        })
      }
      workspace(name, branch, files, true)
    } catch (error) {
      if (!request.signal.aborted) notice.textContent = error.message
    } finally {
      pendingRepo = null
      open.disabled = false
    }
  }
  local.onchange = () => {
    const files = new Map()
    let name
    for (const file of local.files) {
      const [dir, ...parts] = file.webkitRelativePath.split("/")
      if (parts.includes(".git")) continue
      name = dir
      files.set(parts.join("/"), file)
    }
    // A later folder selection owns the editor, even if GitHub is still loading.
    if (files.size) pendingRepo?.abort()
    workspace(name, "main", files)
    local.value = ""
  }

  function workspace(name, branch, files, git = false) {
    if (!files.size) {
      notice.textContent = "No files in this project."
      return
    }
    notice.textContent = ""
    const copies = new Map([[branch, files]])
    const desk = el("div", "", "worktree-desk")
    const bar = el("div", "", "branch-bar")
    const branches = selector("Select branch")
    const storage = new Storage()
    storage.add(branch, files)
    const list = el("div", "", "paths")
    const search = input("Find a file", { type: "search" })
    const side = el("div", "", "tree-pane")
    side.append(search, list)
    const pane = el("div", "", "source-pane")
    const title = el("strong", "Select a file")
    const editor = el("textarea", null, "g-input")
    editor.spellcheck = false
    editor.setAttribute("aria-label", "File content")
    editor.disabled = true
    let current, reading = 0
    const fork = el("form")
    const field = input("New branch name", { required: true })
    field.maxLength = 96
    fork.append(field, button("Create branch", null, "", { type: "submit" }))
    fork.hidden = true
    field.oninput = () => field.setCustomValidity("")
    fork.onsubmit = event => {
      event.preventDefault()
      const newName = field.value.trim()
      if (!newName || copies.has(newName)) {
        field.setCustomValidity("Choose a unique branch name.")
        field.reportValidity()
        return
      }
      copies.set(newName, new Map(copies.get(branch)))
      storage.add(newName, copies.get(newName))
      branch = newName
      field.value = ""
      fork.hidden = true
      refresh()
    }
    function usage() {
      if (desk.isConnected) showStorage(copies.size, storage.totals())
    }
    async function identify(file, bytes) {
      try {
        await storage.identify(file, bytes ?? await file.arrayBuffer(), git)
      } catch {
        // If hashing is unavailable, keep separate source identities.
      }
      usage()
    }
    const download = button("Download file", () => {
      const link = el("a")
      link.href = URL.createObjectURL(new Blob([editor.value], { type: "text/plain" }))
      link.download = current.split("/").pop()
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 3000)
    })
    download.disabled = true
    async function readFile(path) {
      const index = ++reading
      current = path
      for (const row of list.querySelectorAll("button")) {
        if (row.title === path) row.setAttribute("aria-current", "true")
        else row.removeAttribute("aria-current")
      }
      const file = copies.get(branch).get(path)
      editor.disabled = download.disabled = true
      title.textContent = path
      editor.value = ""
      if (file.size > 1_000_000) {
        editor.value = "Preview is limited to text files under 1 MB."
        return
      }
      try {
        const bytes = await file.arrayBuffer()
        if (!git) void identify(file, bytes)
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        if (index !== reading) return
        if (/[\x00\ufffd]/.test(text)) throw new Error()
        editor.value = text
        editor.disabled = download.disabled = false
      } catch {
        if (index === reading) editor.value = "This file cannot be displayed as text."
      }
    }
    editor.oninput = () => {
      const files = copies.get(branch)
      const next = new Blob([editor.value])
      storage.replace(branch, files.get(current), next)
      files.set(current, next)
      void identify(next)
    }
    function paths() {
      const query = search.value.toLowerCase()
      let count = 0
      list.replaceChildren()
      for (const path of copies.get(branch).keys()) {
        if (!path.toLowerCase().includes(query)) continue
        if (++count > 250) {
          list.append(empty("Search to narrow these results."))
          break
        }
        const item = fileRow(path, () => readFile(path))
        if (path === current) item.setAttribute("aria-current", "true")
        list.append(item)
      }
      if (!count) list.append(empty("No matching files."))
    }
    function refresh() {
      branches.replaceChildren(...Array.from(copies.keys(), value => new Option(value, value)))
      branches.value = branch
      usage()
      paths()
      if (current) readFile(current)
    }
    search.oninput = paths
    branches.onchange = () => { branch = branches.value; refresh() }
    bar.append(button("← Projects", () => {
      if (reading && !confirm("Close this workspace? Branches and edits in this tab will be discarded.")) return
      showStorage(0, null)
      advanced.open = false
      root.replaceChildren(home)
    }), el("strong", name), branches, button("Fork branch", () => {
      fork.hidden = !fork.hidden
      if (!fork.hidden) field.focus()
    }))
    pane.append(title, editor, download)
    desk.append(bar, fork)
    if (!meter) {
      status.setAttribute("role", "status")
      status.style.gridColumn = "1 / -1"
      desk.append(status)
    }
    desk.append(side, pane)
    root.replaceChildren(desk)
    refresh()
    readFile([...files.keys()].find(n => /^readme\.md$/i.test(n)) || files.keys().next().value)
  }
}
