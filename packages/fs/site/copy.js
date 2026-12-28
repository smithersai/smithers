const text = document.querySelector("#prompt")
for (const button of document.querySelectorAll("[data-copy]")) {
  const label = button.querySelector("span")
  const original = label.textContent
  let timer
  button.addEventListener("click", async () => {
    clearTimeout(timer)
    try {
      await navigator.clipboard.writeText(text.textContent)
      label.textContent = "Copied"
    } catch {
      // Select the visible prompt, so that the copy shortcut works.
      text.focus()
      getSelection().selectAllChildren(text)
      label.textContent = "Press ⌘C to copy"
    }
    timer = setTimeout(() => { label.textContent = original }, 2500)
  })
}
