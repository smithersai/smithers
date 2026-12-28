const status = document.querySelector<HTMLElement>(".help")!
const hint = "Select a swatch to copy its hex code."
status.textContent = hint
let timer: number | undefined
for (const swatch of document.querySelectorAll<HTMLButtonElement>(".palette button")) {
  const hex = swatch.querySelector("code")!.textContent!
  swatch.setAttribute("aria-label", "Copy " + swatch.querySelector("strong")!.textContent + " " + hex)
  swatch.addEventListener("click", async () => {
    clearTimeout(timer)
    try {
      await navigator.clipboard.writeText(hex)
      status.textContent = "Copied " + hex
    } catch {
      const selection = window.getSelection()
      selection?.selectAllChildren(swatch.querySelector("code")!)
      status.textContent = "Copy the selected color code " + hex
    }
    timer = window.setTimeout(() => { status.textContent = hint }, 2800)
  })
}
