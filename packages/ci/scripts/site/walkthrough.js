// Keep the chosen walkthrough scenario in the URL (#scenario-queue) and restore
// it on load and on Back. The radios already work without this script.
;(() => {
  const picker = document.querySelector(".scenario-picker")
  if (!picker) return
  const prefix = "#scenario-"
  const choose = (hash) => {
    const input = hash.startsWith(prefix) &&
      picker.querySelector("input[value=\"" + CSS.escape(hash.slice(prefix.length)) + "\"]")
    if (!input) return
    input.checked = true
    document.getElementById(hash.slice(1)).scrollIntoView({ block: "nearest" })
  }
  choose(location.hash)
  addEventListener("hashchange", () => choose(location.hash))
  picker.addEventListener("change", (event) => history.replaceState(null, "", prefix + event.target.value))
})()
