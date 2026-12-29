// A new connection requires an explicit route or a hosted one-time link.
{
  const panel = document.getElementById("connect")
  const find = selector => panel.querySelector(selector)
  const status = find(".connection-status")
  const instruction = find("#instruction")
  const confirmation = find(".confirm-pair")
  const preview = find("#prompt")
  const buttons = [...panel.querySelectorAll("[data-client]")]
  const key = "grove.tab.v2"
  const choose = "Choose your agent, then paste the prompt in your project."
  const fallback = "Open https://grovefs.org/ and read https://grovefs.org/llms.txt. Tell me how Grove would work for this project. Do not install anything, run commands or make changes."
  const template = "GROVE_PROMPT"
  let session, socket, retry, active = false, busy = false
  let mode, localSocket, localTimer, approving = false
  const port = find("#local-port")
  const unavailable = "Couldn’t reach the local helper. Check the port, start a fresh invitation and allow loopback access in your browser."
  const chapters = ["water", "bank", "ferns", "seeds", "forest"]
  // A socket reconnect must leave a reopened management panel alone.
  let dismissOnConnect = false
  let selected = buttons[0]
  let pendingCode, expireRequest

  function promptFor(button) {
    if (!/^[a-f0-9]{32}-[a-f0-9]{12}$/.test(session?.invite)) return fallback
    const client = button.dataset.client === "other" ? "my coding agent" : button.querySelector("span:not(.symbol)").textContent
    return template.replace("CLIENT", client).replace("INVITE", session.invite)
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
    find(".local-setup").hidden = true
    find("#grant-length").textContent = localSocket
      ? "On this computer for up to one hour. Disconnect anytime under Agent connected."
      : "Through Grove Cloud for up to 24 hours. Disconnect anytime under Agent connected."
    find(".manage").hidden = true
    find("#other-method").hidden = true
    find("#pair-code").textContent = code.slice(0, 4) + " " + code.slice(4)
    confirmation.hidden = false
    if (!panel.matches(":popover-open")) panel.showPopover()
    expireRequest = setTimeout(() => {
      if (localSocket) endLocal("Code expired. Ask for a new local invitation.")
      else display("Code expired. Ask your agent to try again.")
    }, Math.max(0, until - Date.now()))
  }
  function display(message, connected = false) {
    clearRequest()
    active = connected
    status.textContent = message
    status.classList.toggle("live", connected)
    find(".routes").hidden = !!mode
    find(".local-setup").hidden = mode !== "local" || !!localSocket
    const back = find("#other-method")
    back.hidden = !mode || connected || (!!session && socket?.readyState === WebSocket.OPEN)
    back.textContent = session ? "Stop reconnecting on this tab" : "← Connection options"
    find(".manage").hidden = !session && !connected
    find(".choose").hidden = mode !== "hosted" || (session ? !session.invite || connected : !preview.textContent)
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
    mode = null
    display(message)
  }
  function report() {
    const ws = active && localSocket ? localSocket : socket
    if (ws?.readyState !== WebSocket.OPEN) return
    const center = innerHeight / 2
    const chapter = [...document.querySelectorAll(".chapter")].find(el => {
      const box = el.getBoundingClientRect()
      return box.top <= center && box.bottom > center
    })
    const value = grove.open ? "app" : chapter?.id ?? "cover"
    if (ws.chapter !== value) {
      ws.chapter = value
      ws.send(value)
    }
  }
  window.addEventListener("grove-view", report)
  window.addEventListener("scrollend", report)
  window.addEventListener("resize", report)
  function navigate(data) {
    if (data === "app") grove.enter()
    else if (chapters.includes(data)) {
      grove.leave()
      if (panel.matches(":popover-open")) panel.hidePopover()
      document.getElementById(data).scrollIntoView()
    }
  }
  function openSocket() {
    clearTimeout(retry)
    if (Date.now() >= session.expiresAt) return reset("Session expired. Choose a connection to start again.")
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
      } else navigate(data)
    }
    ws.onclose = event => {
      if (ws !== socket) return
      if ([4002, 4003].includes(event.code)) return reset(event.code === 4002 ? "Connected in another tab" : "Session closed")
      display("Grove Cloud disconnected. Retrying in 4 seconds. Your edits stay in this tab.")
      retry = setTimeout(openSocket, 4000)
    }
  }

  async function sessionAction(action, claim) {
    const decision = action === "approve" || action === "decline"
    if (mode !== "hosted" || busy || (decision && !pendingCode)) return
    busy = true
    mode = "hosted"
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
        cache: "no-store", signal: AbortSignal.timeout(15000)
      })
      if (response.status === 401) return reset("Grove Cloud couldn’t verify this session. Choose a connection to start again.")
      if (decision && response.status === 409) return display("Code expired. Ask your agent to try again.")
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (data.approved) return
      if (data.revoked) return reset("Disconnected. Reopen to connect again.")
      // A new tab also waits for explicit approval of the displayed code.
      dismissOnConnect = true
      const replace = action === "rotate" || action === "decline"
      save({ ...(replace ? current : {}), ...data, canInvite: !!data.invite })
      if (replace && socket?.readyState === WebSocket.OPEN) display("Waiting for agent")
      else openSocket()
    } catch {
      if (!session) {
        save(null)
        display("Live pairing unavailable")
        instruction.textContent = "Grove Cloud didn’t open a session. Try again from Connection options, pair locally or copy the public guide below."
      } else if (decision) status.textContent = "Couldn’t confirm. Try again."
      else if (!action) reset("Tab disconnected. Grove Cloud couldn’t confirm revocation. The hosted session expires separately.")
      else display("Grove Cloud didn’t confirm the change. Check your connection and try again. Your edits stay in this tab.", active)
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
      instruction.textContent = "Copied. Paste into " + client + (session?.invite ? ", sign in, then compare the code here." : ".")
    } catch {
      find("details").open = true
      preview.focus()
      getSelection().selectAllChildren(preview)
      instruction.textContent = "Copy the selected prompt and paste it into " + client + "."
    }
  }
  // The local socket is never persisted or retried. Only a user-supplied port
  // on the fixed loopback address is eligible, and only after a form submit.
  function endLocal(message) {
    clearTimeout(localTimer)
    const old = localSocket
    localSocket = null
    approving = false
    old?.close()
    grove.caption("")
    port.value = ""
    display(message)
  }
  function options(message = "Choose where to connect") {
    mode = null
    endLocal(message)
    find("#local-prompt").hidden = true
    find("#local-copy").textContent = "Copy local instructions"
  }
  function startLocal(event) {
    event.preventDefault()
    if (mode !== "local" || localSocket || session || !event.isTrusted) return
    if (window.top !== window) {
      status.textContent = "Open Grove directly in its own tab to pair a local agent."
      return
    }
    if (!/^\d{4,5}$/.test(port.value) || +port.value < 1024 || +port.value > 65535) {
      status.textContent = "Enter the port from your agent, between 1024 and 65535."
      return port.focus()
    }
    let ws
    try {
      ws = localSocket = new WebSocket("ws://127.0.0.1:" + port.value + "/grove-local/v1", "grove-local-v1")
    } catch { return endLocal(unavailable) }
    display("Waiting for local access…")
    localTimer = setTimeout(() => endLocal(unavailable), 30000)
    ws.onmessage = ({ data }) => {
      if (localSocket !== ws) return
      if (typeof data !== "string" || data.length > 1400) return endLocal(unavailable)
      if (data === "approved" && approving && !active) {
        clearTimeout(localTimer)
        localTimer = setTimeout(() => endLocal("Local access expired. Start a new invitation."), 3600000)
        display("Local agent connected", true)
        if (panel.matches(":popover-open")) panel.hidePopover()
        return report()
      }
      if (active && !data.startsWith("{")) return navigate(data)
      let payload
      try { payload = JSON.parse(data) } catch { return endLocal(unavailable) }
      if (active) {
        const text = payload?.subtitle
        if (typeof text === "string" && Array.from(text).length <= 180 &&
            !/[\p{Cc}\p{Cf}<>]|https?:\/\/|www\./iu.test(text)) grove.caption(text)
        return
      }
      if (approving || pendingCode || !panel.matches(":popover-open") ||
          typeof payload?.code !== "string" || !/^[A-F0-9]{8}$/.test(payload.code) ||
          !Number.isSafeInteger(payload.until) || payload.until <= Date.now() ||
          payload.until > Date.now() + 180000) return endLocal(unavailable)
      clearTimeout(localTimer)
      confirmRequest(payload)
    }
    ws.onclose = () => {
      if (localSocket !== ws) return
      endLocal(active ? "Local agent disconnected. Your edits stay in this tab. Start a new invitation to reconnect." : unavailable)
    }
  }
  function approve(event) {
    if (!event.isTrusted) return
    if (!localSocket) return sessionAction("approve")
    if (!pendingCode || approving || localSocket.readyState !== WebSocket.OPEN) return
    approving = true
    clearRequest()
    status.textContent = "Confirming local connection…"
    localTimer = setTimeout(() => endLocal(unavailable), 5000)
    localSocket.send("approve")
  }
  find("#local-form").onsubmit = startLocal
  find("#local-copy").onclick = async () => {
    const prompt = find("#local-prompt")
    try {
      await navigator.clipboard.writeText(prompt.textContent)
      find("#local-copy").textContent = "Copied · Paste into your agent"
    } catch {
      prompt.hidden = false
      prompt.focus()
      getSelection().selectAllChildren(prompt)
      status.textContent = "Copy the selected instructions and paste them into your agent."
    }
  }
  find("[data-local]").onclick = () => {
    mode = "local"
    display("This computer · No Grove login")
  }
  find("[data-hosted]").onclick = () => {
    mode = "hosted"
    display("Connecting to Grove Cloud…")
    sessionAction()
  }
  find("#other-method").onclick = () => {
    if (session) reset("Tab disconnected. The hosted session will expire separately.")
    else options()
  }
  panel.addEventListener("beforetoggle", event => {
    if (event.newState === "open" && !mode && !busy) options()
    if (event.newState === "closed") {
      find("details").open = false
      if (!session && !active && !busy) options()
    }
  })
  window.addEventListener("pagehide", () => { if (localSocket) options() })
  find("[data-approve]").onclick = approve
  find("[data-decline]").onclick = () => localSocket ? endLocal("Declined. Ask for a new local invitation.") : sessionAction("decline")
  find("[data-rotate]").onclick = () => sessionAction("rotate")
  find("[data-disconnect]").onclick = () => localSocket ? options("Disconnected. Your edits stay in this tab.") : sessionAction("")
  const id = new URL(location.href).searchParams.get("session")
  const token = new URLSearchParams(location.hash.slice(1)).get("claim")
  if (id && token) {
    history.replaceState(null, "", location.pathname)
    if (/^[a-f0-9]{32}$/.test(id) && /^[a-f0-9]{32}$/.test(token)) {
      mode = "hosted"
      sessionAction("claim", { sessionId: id, browserToken: token })
      panel.showPopover()
    }
  } else {
    try {
      sessionStorage.removeItem("grove.tab.v1")
      const saved = JSON.parse(sessionStorage.getItem(key))
      if (saved?.expiresAt > Date.now()) {
        mode = "hosted"
        save(saved)
        openSocket()
      } else sessionStorage.removeItem(key)
    } catch { /* No saved session. */ }
  }
}
