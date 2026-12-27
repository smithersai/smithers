// Voice recognition is optional and strictly on device. Recheck the target
// on delivery so a late transcript cannot edit a replacement form.
async function attachDictation(el) {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition
  if (!Recognition?.available || !("processLocally" in Recognition.prototype)) return
  const lang = navigator.language || "en-US"
  // Chromium's standalone headless shell exposes the API without the
  // underlying media service. Never probe speech on page load.
  if (/HeadlessChrome/.test(navigator.userAgent)) return
  if (!el.isConnected) return
  const fields = Array.from(
    el.querySelectorAll('textarea:not([readonly]),input:not([type]),input[type="text"]')
  ).filter((field) => !field.disabled && !field.matches('[name="json"],[name="fixture"],[name="steps"],[name="data"]'))
  if (!fields.length) return
  let selected,
    active,
    request = 0,
    pending = false
  const control = document.createElement("button")
  control.className = "outline"
  control.type = "button"
  control.textContent = "Dictate"
  control.title = "Select a text field to dictate on this device"
  control.disabled = true
  el.querySelector(".review-heading .flex").prepend(control)
  const cancel = () => {
    ++request
    pending = false
    const previous = active
    active = null
    previous?.abort()
    control.textContent = "Dictate"
    control.setAttribute("aria-pressed", "false")
  }
  for (const field of fields)
    field.addEventListener("focus", () => {
      if (selected !== field) cancel()
      selected = field
      control.disabled = false
    })
  const escape = (event) => {
    if (event.key === "Escape") cancel()
  }
  const dispose = () => {
    cancel()
    control.remove()
    window.removeEventListener("keydown", escape)
    window.removeEventListener("hashchange", dispose)
    window.removeEventListener("pagehide", dispose)
  }
  control.onclick = async () => {
    if (active || pending) return cancel()
    const field = selected
    if (!field?.isConnected || !field.getClientRects().length) return
    const status = el.querySelector('[role="status"]')
    const token = ++request
    pending = true
    control.textContent = "Cancel dictation"
    try {
      if ((await Recognition.available({ langs: [lang], processLocally: true })) !== "available") throw Error()
    } catch {
      if (token !== request) return
      cancel()
      status.textContent = "Install on-device speech support in your browser or use keyboard dictation."
      return
    }
    if (token !== request) return
    pending = false
    if (!control.isConnected || selected !== field || !field.getClientRects().length || active) return cancel()
    const recording = new Recognition()
    const before = field.value,
      start = field.selectionStart,
      end = field.selectionEnd
    recording.lang = lang
    recording.processLocally = true
    recording.continuous = false
    recording.interimResults = false
    active = recording
    control.textContent = "Stop dictation"
    control.setAttribute("aria-pressed", "true")
    recording.onresult = (event) => {
      if (active !== recording || !field.isConnected || !field.getClientRects().length || field.value !== before) return
      const text = event.results[0][0].transcript
      if (field.maxLength >= 0 && before.length + text.length - (end - start) > field.maxLength) {
        status.textContent = "The transcript is too long for this field."
        return
      }
      field.setRangeText(text, start, end, "end")
      field.dispatchEvent(new Event("input", { bubbles: true }))
      field.focus()
    }
    recording.onerror = () => {
      if (active === recording) status.textContent = "On-device dictation stopped. You can still type."
    }
    recording.onend = () => {
      if (active === recording) cancel()
    }
    try {
      recording.start()
    } catch {
      cancel()
      status.textContent = "On-device dictation unavailable."
    }
  }
  window.addEventListener("keydown", escape)
  window.addEventListener("hashchange", dispose)
  window.addEventListener("pagehide", dispose)
  return dispose
}
