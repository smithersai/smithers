import { mount } from "./browser.mjs"

// The workspace opens independently of account services and agent pairing.
const clientId = "client_01MB04DG5G0ZYHW4MFRWES71ZC"
const origin = "https://grovefs.org"
const redirectUri = origin + "/app/"

export function start() {
  const desk = mount(document.querySelector("#workspace"))
  if (location.origin !== origin) return

  const account = document.querySelector("#account")
  account.hidden = false
  let client
  function signedOut() {
    client = null
    desk.setUser(null)
    account.textContent = "Sign in"
  }
  async function auth() {
    const { createClient } = await import("./authkit-0.20.5.mjs")
    client = await createClient(clientId, { redirectUri, onRefreshFailure: signedOut })
    const user = client.getUser()
    if (user) {
      desk.setUser(user)
      account.textContent = "Sign out"
    }
    return client
  }
  async function accountAction(callback) {
    account.disabled = true
    desk.message("")
    try {
      if (client?.getUser()) return await client.signOut({ returnTo: origin + "/" })
      const service = client ?? await auth()
      if (!service.getUser()) {
        if (callback) desk.message("Sign-in was interrupted. Your local workspace is ready.")
        else await service.signIn()
      }
    } catch {
      if (callback) history.replaceState(null, "", "/app/")
      desk.message("Account unavailable. You can still work in this tab.")
    } finally {
      account.disabled = false
    }
  }
  account.onclick = () => accountAction(false)
  const params = new URLSearchParams(location.search)
  if (params.has("error")) {
    history.replaceState(null, "", "/app/")
    desk.message("Sign-in was cancelled.")
  } else if (params.has("code")) {
    accountAction(true)
  }
}
