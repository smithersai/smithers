// Swap only the contents of the illustrations, keeping the scroll observers
// and controls intact. The sample nodes also serve as the reset state.
let restoreSample
function clearEstimate() {
  restoreSample?.()
  restoreSample = null
}

function showEstimate({ branches, fullBytes, sharedBytes }) {
  clearEstimate()
  const find = selector => document.querySelector(selector)
  const chart = find("#ferns")
  const edit = find("#bank .edit-file")
  function resetEdit() {
    find("#bank").classList.remove("edited")
    edit.setAttribute("aria-pressed", "false")
  }
  resetEdit()
  const saved = ["#ferns .explanation", "#ferns .proof", "#bank .drawing", "#bank .chapter-label",
    "#bank .revised code", "#seeds .drawing"].map(selector => {
    const original = find(selector)
    const copy = original.cloneNode(true)
    original.replaceWith(copy)
    return () => copy.replaceWith(original)
  })
  const link = find('.rail a[href="#ferns"]')
  function title(text) {
    link.setAttribute("aria-label", text)
    link.querySelector("span").textContent = text
    find('.next[href="#ferns"]').setAttribute("aria-label", text)
  }
  restoreSample = () => {
    saved.forEach(restore => restore())
    resetEdit()
    chart.classList.remove("personal")
    title(find("#ferns-title").textContent)
  }

  // Branch names are plain text, never markup, paths or navigation targets.
  const single = branches.length === 1
  const names = single ? [1, 2, 3].map(i => branches[0] + " · " + i) : branches
  function shorten(name) {
    const chars = Array.from(name)
    return chars.length > 13 ? chars.slice(0, 4).join("") + "…" + chars.slice(-6).join("") : name
  }
  for (const id of ["bank", "seeds"]) {
    const labels = [...find("#" + id).querySelectorAll(".branch-name")]
    if (labels.length > names.length) labels.splice(1, 1)[0].closest(".worktree").remove()
    labels.forEach((node, i) => {
      node.textContent = shorten(names[i])
      // The short "main" label in the sample has a special inset.
      if (id === "seeds" && i === 0) node.parentNode.setAttribute("transform", "translate(456 72)")
      node.setAttribute("x", "26")
      if (node.getComputedTextLength() > 155) {
        node.setAttribute("textLength", "155")
        node.setAttribute("lengthAdjust", "spacingAndGlyphs")
      }
    })
  }
  find("#bank .chapter-label").textContent = "Example edit · Your repo"
  find("#bank .revised code").textContent = shorten(names[0])
  find("#roots-alt").textContent = "Example edit to utils.ts in " + names[0] + " leaves " + names[1] + " unchanged."
  find("#worktrees-alt").textContent = "Separate workspaces for " + names.join(", ") + "."

  function bytes(value) {
    const unit = Math.min(5, Math.floor(Math.log10(Math.max(1, value)) / 3))
    return Number((value / 1000 ** unit).toPrecision(3)) + " " + ["B", "KB", "MB", "GB", "TB", "PB"][unit]
  }
  const difference = fullBytes - sharedBytes
  const percent = 100 * difference / fullBytes
  const pretty = percent < 1 ? "<1" : percent > 99 ? ">99" : Math.round(percent)
  const headline = difference ? pretty + "% saved" : "No overlap"
  chart.classList.add("personal")
  find("#ferns .chapter-label").textContent = "Your repo · File estimate"
  find("#ferns-title").textContent = headline
  title(headline)
  const note = find("#ferns .measurement")
  const summary = document.createElement("p")
  summary.textContent = difference
    ? "Sharing committed files could save " + bytes(difference) + ". Disk usage was not measured."
    : "These branches share no identical committed files. Estimated savings are 0 B."
  const list = document.createElement("div")
  list.className = "branch-list"
  for (const branch of branches) {
    const item = document.createElement("span")
    item.title = branch
    item.textContent = (single ? "3 agents on " : "") + branch
    list.append(item)
  }
  const inspect = document.createElement("a")
  inspect.className = "learn"
  inspect.href = "#bank"
  inspect.textContent = "See branches ↑"
  const clear = document.createElement("button")
  clear.type = "button"
  clear.className = "learn"
  clear.textContent = "Clear result"
  clear.onclick = () => {
    clearEstimate()
    find("#ferns .learn").focus({ preventScroll: true })
  }
  note.replaceChildren(summary, list, inspect, clear)
  chart.querySelectorAll(".proof dl > div").forEach((row, i) => {
    const size = i ? sharedBytes : fullBytes
    row.querySelector("dt").textContent = i ? "Unique content" : "Full copies"
    row.querySelector("b").textContent = bytes(size)
    row.querySelector("dd span").remove()
    row.querySelector(".track > div").style.width = (100 * size / fullBytes) + "%"
  })
  chart.scrollIntoView()
}
