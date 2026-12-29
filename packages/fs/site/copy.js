const text = document.querySelector("#prompt")
for (const button of document.querySelectorAll("[data-copy]")) {
  const label = button.querySelector("span")
  const original = label.textContent
  const note = button.parentElement.querySelector(".copied-note")
  let timer
  button.addEventListener("click", async () => {
    clearTimeout(timer)
    if (note) note.hidden = true
    try {
      await navigator.clipboard.writeText(text.textContent)
      label.textContent = "Copied"
      if (note) note.hidden = false
    } catch {
      // Open the prompt first so the selection and copy shortcut are visible.
      const install = document.querySelector("#install")
      if (install.showPopover && !install.matches(":popover-open")) install.showPopover()
      text.focus()
      getSelection().selectAllChildren(text)
      label.textContent = "Press ⌘C to copy"
    }
    timer = setTimeout(() => {
      label.textContent = original
      if (note) note.hidden = true
    }, 2500)
  })
}
