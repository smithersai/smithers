/**
 * Copies `text` when `button` is clicked. `show` learns whether the clipboard took it,
 * and `restore` runs 2.5 seconds after the latest click. Returns the cleanup.
 */
export const copyOnClick = (
  button: HTMLButtonElement,
  text: string,
  show: (copied: boolean) => void,
  restore: () => void,
): (() => void) => {
  let reset: number | undefined
  let attempt = 0

  async function copy() {
    const current = ++attempt
    window.clearTimeout(reset)
    let copied = false
    try {
      await navigator.clipboard.writeText(text)
      copied = true
    } catch {
      // Browsers may deny clipboard permission or omit the API altogether.
    }
    if (current !== attempt) return
    show(copied)
    reset = window.setTimeout(restore, 2500)
  }

  button.addEventListener("click", copy)
  return () => {
    ++attempt
    window.clearTimeout(reset)
    button.removeEventListener("click", copy)
  }
}
