const grove = (() => {
  const find = selector => document.querySelector(selector)
  const space = find("#grove-space")
  const passage = find("#passage")
  const captions = find("#captions")
  const scenes = document.querySelectorAll("header, .cover, .story")
  const root = document.documentElement
  let starting = false, entrance, subtitleTimer, workspace
  let returnURL = "/"

  function caption(text) {
    clearTimeout(subtitleTimer)
    captions.querySelector('[role="status"]').textContent = text
    captions.hidden = !text
    if (text) subtitleTimer = setTimeout(() => caption(""), Math.max(4800, text.length * 70))
  }
  captions.querySelector("button").onclick = () => caption("")

  function initApp() {
    if (!find("#workspace-style")) {
      const css = document.createElement("link")
      css.id = "workspace-style"
      css.rel = "stylesheet"
      css.href = "/app/workspace.css"
      document.head.append(css)
    }
    workspace ??= import("/app/workspace.mjs").then(module => module.start()).catch(() => {
      workspace = null
      find("#workspace").textContent = "Couldn’t open the workspace. Check your connection and reload."
    })
  }
  const storage = find("#storage")
  document.addEventListener("pointerdown", event => {
    if (storage.open && !storage.contains(event.target)) storage.open = false
  })
  storage.addEventListener("keydown", event => {
    if (event.key === "Escape" && storage.open) {
      storage.open = false
      storage.querySelector("summary").focus()
      event.stopPropagation()
    }
  })
  function arrived() {
    starting = false
    space.hidden = false
    space.querySelector(".app-bar").append(find("#agent-controls"))
    passage.hidden = true
    passage.querySelector(".pollen").replaceChildren()
    root.classList.add("inside")
    root.classList.remove("entering")
    find("#workspace").focus({ preventScroll: true })
    window.dispatchEvent(new Event("grove-view"))
  }
  function enter() {
    if (starting || !space.hidden) return
    const panel = find("#connect")
    if (panel.matches(":popover-open")) panel.hidePopover()
    const direct = location.pathname === "/app/"
    scenes.forEach(scene => scene.inert = true)
    initApp()
    if (!direct) {
      returnURL = location.pathname + location.search + location.hash
      history.pushState(null, "", "/app/")
    }
    if (direct || matchMedia("(prefers-reduced-motion: reduce)").matches) return arrived()
    starting = true
    root.classList.add("entering")
    passage.hidden = false
    // The camera passes seeds at different distances on the way to the clearing.
    for (let i = 0; i < 66; i++) {
      const seed = document.createElement("i")
      const angle = i * 2.4, radius = 5 + i % 11
      seed.style.cssText = "--x:" + Math.cos(angle) * radius + "vmax;--y:" + Math.sin(angle) * radius + "vmax;--delay:" + (310 + i * 17) + "ms"
      passage.querySelector(".pollen").append(seed)
    }
    entrance = setTimeout(arrived, 2350)
    window.dispatchEvent(new Event("grove-view"))
  }
  function leave() {
    if (!starting && space.hidden) return
    clearTimeout(entrance)
    starting = false
    storage.open = false
    space.before(find("#agent-controls"))
    space.hidden = passage.hidden = true
    passage.querySelector(".pollen").replaceChildren()
    root.classList.remove("entering", "inside")
    scenes.forEach(scene => scene.inert = false)
    if (location.pathname === "/app/") history.replaceState(null, "", returnURL)
    window.dispatchEvent(new Event("grove-view"))
  }
  find("#use-browser").onclick = enter
  find("#back-home").onclick = leave
  addEventListener("popstate", () => location.pathname === "/app/" ? enter() : leave())
  addEventListener("keydown", event => {
    if (event.key !== "Escape") return
    if (!captions.hidden) caption("")
    else if (starting) leave()
  })
  if (location.pathname === "/app/") enter()
  return { enter, leave, caption, get open() { return starting || !space.hidden } }
})()
