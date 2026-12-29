// A session starts only on Connect agent or when following an agent's one-time link.
{
  const panel = document.getElementById("connect")
  const find = selector => panel.querySelector(selector)
  const status = find(".connection-status")
  const instruction = find("#instruction")
  const confirmation = find(".confirm-pair")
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
  let pendingCode, expireRequest

  function promptFor(button) {
    if (!/^[a-f0-9]{32}-[a-f0-9]{12}$/.test(session?.invite)) return fallback
    const client = button.dataset.client === "other" ? "my coding agent" : button.querySelector("span:not(.symbol)").textContent
    return template.replace("CLIENT", client).replace("ORIGIN", location.origin).replace("INVITE", session.invite)
  }
  function clearRequest() {
    clearTimeout(expireRequest)
    pendingCode = null
    confirmation.hidden = true
    find("#pair-code").textContent = ""
  }
  function confirmRequest({ code, until }) {
    clearRequest()
    pendingCode = code
    status.textContent = "Waiting for your approval"
    find(".choose").hidden = true
    find(".manage").hidden = true
    find("#pair-code").textContent = code.slice(0, 4) + " " + code.slice(4)
    confirmation.hidden = false
    if (!panel.matches(":popover-open")) panel.showPopover()
    expireRequest = setTimeout(() => {
      display("Code expired. Ask your agent to try again.")
    }, Math.max(0, until - Date.now()))
  }
  function display(message, connected = false) {
    clearRequest()
    active = connected
    status.textContent = message
    status.classList.toggle("live", connected)
    find(".manage").hidden = !session
    find(".choose").hidden = !!session && (!session.invite || connected)
    find("[data-rotate]").hidden = !session?.canInvite
    document.querySelector("#agent-controls").hidden = !connected
    document.querySelector("#workspace-connect").hidden = connected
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
    preview.textContent = value?.invite ? promptFor(selected) : fallback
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
      if (data === "approved") {
        // The prompt is spent. Wait for the agent to confirm the connection.
        if (session.invite) save({ ...session, invite: null })
        display("Approved. Waiting for agent…")
        dismissOnConnect = true
      } else if (data === "connected" || data === "waiting") {
        const connected = data === "connected"
        display(connected ? "Agent connected" : "Waiting for agent", connected)
        if (connected && dismissOnConnect && panel.matches(":popover-open")) panel.hidePopover()
        dismissOnConnect = !connected
        report()
      } else if (typeof data === "string" && data.startsWith("{")) {
        const payload = JSON.parse(data)
        if (payload.code) return confirmRequest(payload)
        const { estimate, subtitle } = payload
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
    const decision = action === "approve" || action === "decline"
    if (busy || (decision && !pendingCode)) return
    busy = true
    const current = claim || session
    const path = current ? "/" + current.sessionId + (action ? "/" + action : "") : ""
    for (const button of panel.querySelectorAll("button:not(.dismiss, #use-browser)")) button.disabled = true
    try {
      const response = await fetch("/api/sessions" + path, {
        method: current && !action ? "DELETE" : "POST",
        headers: current ? {
          Authorization: "Bearer " + current.browserToken,
          ...(decision ? { "X-Grove-Code": pendingCode } : {})
        } : {},
        cache: "no-store"
      })
      if (response.status === 401) return reset("Session expired. Reopen to connect.")
      if (decision && response.status === 409) return display("Code expired. Ask your agent to try again.")
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (data.approved) return
      if (data.revoked) return reset("Disconnected. Reopen to connect again.")
      // The agent can pair before the browser finishes claiming its link.
      dismissOnConnect = true
      const replace = action === "rotate" || action === "decline"
      save({ ...(replace ? current : {}), ...data, canInvite: !!data.invite })
      if (replace && socket?.readyState === WebSocket.OPEN) display("Waiting for agent")
      else openSocket()
    } catch {
      if (!session) {
        save(null)
        display("Live pairing unavailable")
        instruction.textContent = "Choose an agent to copy the public guide prompt instead."
      } else if (decision) status.textContent = "Couldn’t confirm. Try again."
      else display("Couldn’t update the session. Try again.", active)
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
      instruction.textContent = "Copied. Paste into " + client + (session?.invite ? ", then compare the code here." : ".")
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
  find("[data-approve]").onclick = () => sessionAction("approve")
  find("[data-decline]").onclick = () => sessionAction("decline")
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
        // Never restore a legacy prompt containing the reusable agent credential.
        const { mcpToken, ...current } = saved
        save(current)
        if (mcpToken) sessionAction("rotate")
        else openSocket()
      } else sessionStorage.removeItem(key)
    } catch { /* No saved session. */ }
  }
}
