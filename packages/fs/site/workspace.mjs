import { createClient } from "./authkit-0.20.5.mjs"

// WorkOS public client, not a server credential. Never pass this app’s session to another service.
const clientId = "client_01MB04DG5G0ZYHW4MFRWES71ZC"
const origin = "https://grovefs.org"
const redirectUri = origin + "/app/"

export async function start() {
  const find = selector => document.querySelector(selector)
  const message = find("#login-message")
  const buttons = [...document.querySelectorAll("[data-login]")]
  const lock = value => buttons.forEach(button => button.disabled = value)
  const canonical = location.origin === origin
  lock(true)
  let auth
  try {
    auth = await createClient(clientId, { redirectUri,
      onRefreshFailure() {
        if (find(".gate").hidden) location.replace("/app/")
      }
    })
  } catch {
    history.replaceState(null, "", "/app/")
    message.textContent = "Sign-in was interrupted. Reload to try again."
    return
  }
  if (location.search.includes("error=")) {
    history.replaceState(null, "", "/app/")
    message.textContent = "Sign-in was cancelled. You can try again."
  }
  lock(false)
  for (const button of buttons) button.onclick = async () => {
    if (!canonical) return location.assign(redirectUri)
    lock(true)
    const method = button.dataset.login
    try {
      if (method === "signup") return await auth.signUp()
      if (method === "email") return await auth.signIn()
      const url = new URL(await auth.getSignInUrl())
      url.searchParams.set("provider", method)
      url.searchParams.delete("screen_hint")
      location.assign(url)
    } catch {
      message.textContent = "Couldn’t reach WorkOS. Please try again."
      lock(false)
    }
  }
  addEventListener("pageshow", () => lock(false))
  const user = auth.getUser()
  if (!user) return
  const css = document.createElement("link")
  css.rel = "stylesheet"
  css.href = "/app/workspace.css"
  document.head.append(css)
  const signOut = find("#sign-out")
  signOut.hidden = false
  signOut.onclick = () => auth.signOut({ returnTo: origin + "/" })
  const { mount } = await import("./browser.mjs")
  mount(find("#workspace"), user)
  find(".gate").hidden = true
  find("#workspace").hidden = false
}
