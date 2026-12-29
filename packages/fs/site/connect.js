// A session starts only on Connect agent or when following an agent's one-time link.
{
  const panel = document.getElementById("connect")
  const find = selector => panel.querySelector(selector)
  const status = find(".connection-status")
  const instruction = find("#instruction")
  const preview = find("#prompt")
  const buttons = [...panel.querySelectorAll("[data-client]")]
  const key = "grove.tab.v1"
  const choose = "Choose your agent, then paste the prompt in your project."
  const fallback = "Open https://grovefs.org/ and read https://grovefs.org/llms.txt. Tell me how Grove would work for this project. Do not install anything, run commands or make changes."
  const template = "GROVE_PROMPT"
  let session, socket, retry, active = false, busy = false
  // A socket reconnect must leave a reopened management panel alone.
  let dismissOnConnect = false
  let selected = buttons[0]

  function promptFor(button) {
    if (!session?.mcpToken) return fallback
    const client = button.dataset.client === "other" ? "my coding agent" : button.querySelector("span:not(.symbol)").textContent
    return template.replace("CLIENT", client).replace("ENDPOINT", location.origin + "/mcp").replace("TOKEN", session.mcpToken)
  }
  function display(message, connected = false) {
    active = connected
    status.textContent = message
    status.classList.toggle("live", connected)
    find(".manage").hidden = !session
    find(".choose").hidden = !!session && !session.mcpToken
    find("[data-rotate]").hidden = !session?.mcpToken
    document.querySelector("#agent-controls").hidden = !connected
    for (const button of document.querySelectorAll("[data-connect]")) {
      button.querySelector("span").textContent = connected ? "Enter Grove" : "Connect agent"
      if (connected) button.removeAttribute("popovertarget")
      else button.setAttribute("popovertarget", "connect")
      button.onclick = connected ? grove.enter : null
    }
    document.querySelector(".last > p").textContent = connected
      ? "Your agent is connected. Step into your workspace."
      : "Connect your agent or ask it to open grovefs.org."
  }
  function save(value) {
    clearEstimate()
    grove.caption("")
    session = value
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value))
      else sessionStorage.removeItem(key)
    } catch { /* Private windows can keep the session in memory. */ }
    preview.textContent = value?.mcpToken ? promptFor(selected) : fallback
    find("details").open = false
    instruction.textContent = choose
    buttons.forEach(button => button.classList.remove("copied"))
  }
  function reset(message) {
    clearTimeout(retry)
    const old = socket
    socket = null
    old?.close()
    save(null)
    display(message)
  }
  function report() {
    if (socket?.readyState !== WebSocket.OPEN) return
    const center = innerHeight / 2
    const chapter = [...document.querySelectorAll(".chapter")].find(el => {
      const box = el.getBoundingClientRect()
      return box.top <= center && box.bottom > center
    })
    const value = grove.open ? "app" : chapter?.id ?? "cover"
    if (socket.chapter !== value) {
      socket.chapter = value
      socket.send(value)
    }
  }
  window.addEventListener("grove-view", report)
  window.addEventListener("scrollend", report)
  window.addEventListener("resize", report)
  function openSocket() {
    clearTimeout(retry)
    if (Date.now() >= session.expiresAt) return reset("Session expired. Reopen to connect.")
    display("Connecting to this tab…")
    const url = new URL("/api/sessions/" + session.sessionId + "/ws", location.origin)
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
    const ws = socket = new WebSocket(url, ["grove", session.browserToken])
    ws.onmessage = ({ data }) => {
      if (ws !== socket) return
      if (data === "connected" || data === "waiting") {
        const connected = data === "connected"
        display(connected ? "Agent connected" : "Waiting for agent", connected)
        if (connected && dismissOnConnect && panel.matches(":popover-open")) panel.hidePopover()
        dismissOnConnect = !connected
        report()
      } else if (typeof data === "string" && data.startsWith("{")) {
        const { estimate, subtitle } = JSON.parse(data)
        if (typeof subtitle === "string") return grove.caption(subtitle)
        if (!estimate) return
        grove.leave()
        if (panel.matches(":popover-open")) panel.hidePopover()
        showEstimate(estimate)
      } else if (data === "app") {
        grove.enter()
      } else if (["water", "bank", "ferns", "seeds", "forest"].includes(data)) {
        grove.leave()
        if (panel.matches(":popover-open")) panel.hidePopover()
        document.getElementById(data).scrollIntoView()
      }
    }
    ws.onclose = event => {
      if (ws !== socket) return
      if ([4002, 4003].includes(event.code)) return reset(event.code === 4002 ? "Connected in another tab" : "Session closed")
      display("Reconnecting…")
      retry = setTimeout(openSocket, 4000)
    }
  }

  async function sessionAction(action, claim) {
    if (busy) return
    busy = true
    const current = claim || session
    const path = current ? "/" + current.sessionId + (action ? "/" + action : "") : ""
    for (const button of panel.querySelectorAll("button:not(.dismiss)")) button.disabled = true
    try {
      const response = await fetch("/api/sessions" + path, {
        method: current && !action ? "DELETE" : "POST",
        headers: current ? { Authorization: "Bearer " + current.browserToken } : {},
        cache: "no-store"
      })
      if (response.status === 401) return reset("Session expired. Reopen to connect.")
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (data.revoked) return reset("Disconnected. Reopen to connect again.")
      // The agent can pair before the browser finishes claiming its link.
      dismissOnConnect = true
      save(action === "rotate" ? { ...session, ...data } : data)
      if (action === "rotate") display("Waiting for agent")
      else openSocket()
    } catch {
      if (!session) {
        save(null)
        display("Live pairing unavailable")
        instruction.textContent = "Choose an agent to copy the public guide prompt instead."
      } else display("Couldn’t update the session. Try again.", active)
    } finally {
      busy = false
      for (const button of panel.querySelectorAll("button:disabled")) button.disabled = false
    }
  }

  for (const button of buttons) button.onclick = async () => {
    selected = button
    const text = preview.textContent = promptFor(button)
    const client = button.dataset.client === "other" ? "your agent" : button.querySelector("span:not(.symbol)").textContent
    buttons.forEach(item => item.classList.remove("copied"))
    try {
      await navigator.clipboard.writeText(text)
      button.classList.add("copied")
      instruction.textContent = "Copied. Paste the prompt into " + client + " in your project."
    } catch {
      find("details").open = true
      preview.focus()
      getSelection().selectAllChildren(preview)
      instruction.textContent = "Copy the selected prompt and paste it into " + client + "."
    }
  }
  panel.addEventListener("beforetoggle", event => {
    if (event.newState === "open" && !session) {
      display("Connecting to this tab…")
      sessionAction()
    } else if (event.newState === "closed") {
      find("details").open = false
    }
  })
  find("[data-rotate]").onclick = () => sessionAction("rotate")
  find("[data-disconnect]").onclick = () => sessionAction("")
  const id = new URL(location.href).searchParams.get("session")
  const token = new URLSearchParams(location.hash.slice(1)).get("claim")
  if (id && token) {
    history.replaceState(null, "", location.pathname)
    if (/^[a-f0-9]{32}$/.test(id) && /^[a-f0-9]{32}$/.test(token)) {
      sessionAction("claim", { sessionId: id, browserToken: token })
      panel.showPopover()
    }
  } else {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key))
      if (saved?.expiresAt > Date.now()) {
        save(saved)
        openSocket()
      } else sessionStorage.removeItem(key)
    } catch { /* No saved session. */ }
  }
}
