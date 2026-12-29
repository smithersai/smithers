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

// Enhance the server-rendered download list. Only load the selected preview.
const links = document.querySelector<HTMLElement>(".card-links")!
const choices = Array.from(links.querySelectorAll("a"))
const picker = document.querySelector<HTMLElement>(".card-picker")!
const select = picker.querySelector("select")!
const download = picker.querySelector("a")!
const preview = document.querySelector<HTMLImageElement>("#card-preview")!
for (const choice of choices) select.add(new Option(choice.textContent!, choice.href))
function selectCard() {
  const selected = choices[select.selectedIndex]!
  preview.src = selected.href
  preview.alt = selected.textContent + " social card"
  download.href = selected.href
  download.download = selected.download
  download.setAttribute("aria-label", "Download PNG for " + selected.textContent)
}
select.addEventListener("change", selectCard)
selectCard()
links.hidden = true
picker.hidden = false
