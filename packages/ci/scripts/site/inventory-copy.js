// Leave the command selectable even without the Clipboard API.
;(() => {
  const command = document.querySelector(".manual-start code")
  if (!command || !navigator.clipboard?.writeText) return
  const box = document.createElement("div")
  box.className = "inventory"
  const button = document.createElement("button")
  button.type = "button"
  button.setAttribute("aria-label", "Copy inventory command")
  const status = document.createElement("span")
  status.setAttribute("role", "status")
  const glyph = (path) =>
    `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`
  const copy = glyph("M8 8h12v12H8zM4 16V4h12")
  button.innerHTML = copy
  button.title = "Copy inventory command"
  command.replaceWith(box)
  box.append(command, button)
  box.after(status)
  let reset
  const restore = () => {
    delete button.dataset.done
    button.innerHTML = copy
    button.title = "Copy inventory command"
    status.textContent = ""
  }
  button.onclick = async () => {
    if (button.hasAttribute("aria-busy")) return
    button.setAttribute("aria-busy", "true")
    clearTimeout(reset)
    restore()
    try {
      await navigator.clipboard.writeText(command.textContent)
      button.dataset.done = ""
      button.title = "Command copied"
      button.innerHTML = glyph("M4 12l5 5 11-11")
      status.textContent = "Command copied"
    } catch {
      window.getSelection()?.selectAllChildren(command)
      status.textContent = "Command selected. Use your device’s Copy action."
    } finally {
      button.removeAttribute("aria-busy")
    }
    reset = setTimeout(restore, 2400)
  }
})()
