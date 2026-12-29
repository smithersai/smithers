// A local browser workspace. File handles, edits and branches live only in this tab.
// WorkOS identity is never sent to GitHub or exchanged for a Cloud permission.
export function mount(root) {
  const el = (tag, text, name) => {
    const node = document.createElement(tag)
    if (name) node.className = name
    if (text) node.textContent = text
    return node
  }
  function button(label, click, name) {
    const b = el("button", label, name)
    b.type = "button"
    b.onclick = click
    return b
  }
  const home = el("div", "", "desk")
  const welcome = el("h2", "Your workspace")
  const local = el("input")
  local.type = "file"
  local.multiple = true
  local.setAttribute("webkitdirectory", "")
  local.hidden = true
  const form = el("form")
  const repo = el("input")
  repo.placeholder = "owner/repository"
  repo.setAttribute("aria-label", "Public GitHub repository")
  repo.required = true
  const open = el("button", "Open repo")
  form.append(repo, open)
  const notice = el("p")
  notice.setAttribute("role", "status")
  const accountStatus = el("p", "", "account-status")
  accountStatus.setAttribute("role", "status")
  const terminal = el("a", "Cloud terminal ↗")
  terminal.href = "https://smithers.sh/app"
  terminal.target = "_blank"
  terminal.rel = "noopener noreferrer"
  home.append(welcome, el("p", "Open a public GitHub repo or a local folder."), form,
    button("Choose local folder", () => local.click(), "choose-folder"), local, notice, accountStatus,
    el("p", "Branches and edits stay in this tab. Download changes before you leave.", "privacy"),
    terminal, el("small", "Requires separate Cloud access."))
  root.replaceChildren(home)

  async function github(path) {
    const response = await fetch("https://api.github.com/repos/" + path, { credentials: "omit", referrerPolicy: "no-referrer" })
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
    try {
      const info = await github(name)
      const branch = info.default_branch
      const data = await github(name + "/git/trees/" + encodeURIComponent(branch) + "?recursive=1")
      if (data.truncated) throw new Error("This tree exceeds GitHub’s limit. Choose its local folder instead.")
      const files = new Map()
      for (const entry of data.tree) {
        if (entry.type !== "blob") continue
        files.set(entry.path, {
          size: entry.size,
          async text() {
            const blob = await github(name + "/git/blobs/" + entry.sha)
            return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(blob.content), c => c.charCodeAt(0)))
          }
        })
      }
      workspace(name, branch, files)
    } catch (error) {
      notice.textContent = error.message
    } finally {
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
    workspace(name, "main", files)
    local.value = ""
  }

  // Changing account state must never reset a folder or an open editor.
  return {
    setUser(user) {
      welcome.textContent = user?.firstName ? "Welcome, " + user.firstName : "Your workspace"
    },
    message(text) { accountStatus.textContent = text }
  }

  function workspace(name, branch, files) {
    if (!files.size) {
      notice.textContent = "No files in this project."
      return
    }
    notice.textContent = ""
    const copies = new Map([[branch, files]])
    const desk = el("div", "", "worktree-desk")
    const bar = el("div", "", "branch-bar")
    const branches = el("select")
    branches.setAttribute("aria-label", "Select branch")
    const stats = el("p")
    const list = el("div", "", "paths")
    const search = el("input")
    search.type = "search"
    search.placeholder = "Find a file"
    search.setAttribute("aria-label", search.placeholder)
    const side = el("div", "", "tree-pane")
    side.append(search, list)
    const pane = el("div", "", "source-pane")
    const title = el("strong", "Select a file")
    const editor = el("textarea")
    editor.spellcheck = false
    editor.setAttribute("aria-label", "File content")
    editor.disabled = true
    let current, reading = 0
    const fork = el("form")
    const field = el("input")
    field.placeholder = "New branch name"
    field.setAttribute("aria-label", field.placeholder)
    field.maxLength = 96
    field.required = true
    fork.append(field, el("button", "Create branch"))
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
      branch = newName
      field.value = ""
      fork.hidden = true
      refresh()
    }
    function usage() {
      const shared = new Set()
      let full = 0, stored = 0
      for (const snapshot of copies.values()) for (const file of snapshot.values()) {
        full += file.size
        if (!shared.has(file)) stored += file.size
        shared.add(file)
      }
      const size = n => n < 1000 ? n + " B" : n < 1e6 ? (n / 1e3).toFixed(1) + " KB" : (n / 1e6).toFixed(2) + " MB"
      stats.textContent = size(stored) + " of file content · " + size(full - stored) + " saved by sharing"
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
      const file = copies.get(branch).get(path)
      editor.disabled = download.disabled = true
      title.textContent = path
      editor.value = ""
      if (file.size > 1_000_000) {
        editor.value = "Preview is limited to text files under 1 MB."
        return
      }
      try {
        const text = await file.text()
        if (index !== reading) return
        if (/[\x00\ufffd]/.test(text)) throw new Error()
        editor.value = text
        editor.disabled = download.disabled = false
      } catch {
        if (index === reading) editor.value = "This file cannot be displayed as text."
      }
    }
    editor.oninput = () => {
      copies.get(branch).set(current, new Blob([editor.value]))
      usage()
    }
    function paths() {
      const query = search.value.toLowerCase()
      let count = 0
      list.replaceChildren()
      for (const path of copies.get(branch).keys()) {
        if (!path.toLowerCase().includes(query)) continue
        if (++count > 250) {
          list.append(el("p", "Search to narrow these results."))
          break
        }
        const item = button(path, () => readFile(path))
        item.title = path
        list.append(item)
      }
      if (!count) list.append(el("p", "No matching files."))
    }
    function refresh() {
      branches.replaceChildren(...Array.from(copies.keys(), value => new Option(value, value)))
      branches.value = branch
      usage()
      paths()
      if (current) readFile(current)
    }
    branches.onchange = () => { branch = branches.value; refresh() }
    bar.append(button("← Projects", () => {
      if (reading && !confirm("Close this workspace? Branches and edits in this tab will be discarded.")) return
      root.replaceChildren(home)
    }), el("strong", name), branches, button("Fork branch", () => {
      fork.hidden = !fork.hidden
      if (!fork.hidden) field.focus()
    }))
    pane.append(title, editor, download)
    desk.append(bar, fork, stats, side, pane)
    root.replaceChildren(desk)
    refresh()
    readFile([...files.keys()].find(n => /^readme\.md$/i.test(n)) || files.keys().next().value)
  }
}
