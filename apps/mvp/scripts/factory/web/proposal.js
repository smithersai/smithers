export function proposalUI({ api, dialog, btn, chunk, esc, foot, head, ic, inline, show }) {
  let selection

  function file({ path, added, removed, lines, truncated }, index) {
    let left, right
    const rows = lines
      .map((line) => {
        const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
        if (range) {
          left = Number(range[1])
          right = Number(range[2])
        }
        const meta = range || line.startsWith("\\")
        const plus = line.startsWith("+")
        const minus = line.startsWith("-")
        const kind = meta ? "range" : plus ? "insert" : minus ? "remove" : "context"
        return `<div class="${kind}"><i>${meta || plus ? "" : left++}</i><i>${meta || minus ? "" : right++}</i><code>${esc(line)}</code></div>`
      })
      .join("")
    const stat = added == null ? "Binary file" : `<b>+${added}</b><strong>−${removed}</strong>`
    return `<details class="patch-file" ${index ? "" : "open"}>
      <summary>${ic("chevron-right", 14)}<code>${esc(path)}</code>${stat}</summary>
      <div class="patch-lines" role="region" aria-label="Diff for ${esc(path)}" tabindex="0">${rows}</div>
      ${truncated ? "<p>Preview shortened. Inspect the full file in Outputs before accepting.</p>" : ""}
    </details>`
  }

  async function open(edition, request, outputs) {
    const expected = { edition, request, outputs }
    selection = expected
    const title = head("Compare with Git", "Files changed")
    show(title + chunk('<p id="preparing" role="status">Checking the patch against Git…</p>'), true)
    const loading = dialog.querySelector("#preparing")
    const result = await api("proposal", expected)
    if (!dialog.open || !loading.isConnected || selection !== expected) return
    const { files, base, tree, accepted, pending, digest } = result
    selection = { ...expected, digest }
    const tab = (flag, title) => btn("proposal:" + flag, title, (flag === "outputs") === outputs ? "on" : "")
    const tabs = '<div class="tabs row">' + tab("recipe", "Recipe only") + tab("outputs", "Recipe + outputs") + "</div>"
    const summary = files.length
      ? `<div class="row patch-check">${ic("circle-check")} Applies cleanly to <code title="${base}">${base.slice(0, 8)}</code></div>
         <p>${files.length} ${files.length === 1 ? "file" : "files"} changed · Resulting tree <code title="${tree}">${tree.slice(0, 8)}</code></p>`
      : "<h3>No files changed</h3><p>" +
        (outputs
          ? "All selected files match Git."
          : "The recipe matches Git. Include outputs to compare generated files.") +
        "</p>"
    let actions = btn("close", "Done", "outline")
    if (files.length) {
      actions = accepted
        ? btn("save-patch", inline("download", "Download patch"), "primary")
        : `<span>${pending.length} ${pending.length === 1 ? "revision needs" : "revisions need"} review</span>` +
          btn("goto:Inbox", "Review outputs", "primary")
    }
    const apply =
      !accepted || !files.length
        ? ""
        : `<details class="patch-help"><summary>How to apply this patch</summary><p>From a clean checkout of <code>${base.slice(0, 8)}</code>, run these commands with the downloaded file in the current directory.</p><pre>git apply --check ${filename()}\ngit apply --index ${filename()}\ngit write-tree</pre><p>The printed tree should be</p><pre>${tree}</pre></details>`
    show(title + tabs + chunk(summary + files.map(file).join("") + apply) + foot(actions), true)
    for (const button of dialog.querySelectorAll(".tabs button"))
      button.setAttribute("aria-pressed", String(button.classList.contains("on")))
    dialog.querySelector(".tabs .on").focus({ preventScroll: true })
  }
  const filename = () =>
    "factory-" + (selection.outputs ? "outputs-" : "recipe-") + selection.digest.slice(0, 8) + ".patch"
  async function download() {
    const expected = selection
    const button = dialog.querySelector("[data-do=save-patch]")
    button.disabled = true
    try {
      const { patch } = await api("patch", expected)
      if (!dialog.open || !button.isConnected || selection !== expected) return
      const link = document.createElement("a")
      link.href = URL.createObjectURL(new Blob([patch], { type: "application/octet-stream" }))
      link.download = filename()
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    } finally {
      button.disabled = false
    }
  }
  return { open, download }
}
