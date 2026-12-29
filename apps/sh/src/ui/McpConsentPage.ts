import { DEVICE_PERSON_HEADER, ROLES, SESSION_ROUTE, SIGN_IN, SIGN_IN_FAILED, SIGN_IN_FAILED_PARAM, signInHref } from "@smthrs/mvp/contracts/auth"
import { Schema } from "effect"
import { MCP_OAUTH_AUTHORIZE_ROUTE, MCP_SCOPES, type McpConsentDetails } from "@smthrs/mvp/contracts/mcp"
import * as Copy from "@smthrs/mvp/mcp/copy"
import { consentView, verifiedRedirect } from "@smthrs/mvp/mcp/view"
import "./cloud.css"

// The terminal client shares the MCP contract and presentation with the repository app.
// Keep the review and decision bound to the same GitHub session, even across tab changes.
const isSession = Schema.is(Schema.Struct({
  signedIn: Schema.Literal(true), personId: Schema.NonEmptyString, login: Schema.NonEmptyString,
}))
const isSignedOut = Schema.is(Schema.Struct({ signedIn: Schema.Literal(false), available: Schema.optional(Schema.Boolean) }))
const isRefusal = Schema.is(Schema.Struct({ code: Schema.NonEmptyString }))
const isDecision = Schema.is(Schema.Struct({ redirectTo: Schema.NonEmptyString }))
const isConsent = Schema.is(Schema.Struct({
  clientId: Schema.NonEmptyString,
  clientName: Schema.NonEmptyString,
  redirectUri: Schema.NonEmptyString,
  repoScope: Schema.NullOr(Schema.NonEmptyString),
  scopes: Schema.Array(Schema.Literals(MCP_SCOPES)),
  state: Schema.NullOr(Schema.String),
  codeChallenge: Schema.NonEmptyString,
  codeChallengeMethod: Schema.Literal("S256"),
  login: Schema.NonEmptyString,
  effectiveRole: Schema.NullOr(Schema.Literals(ROLES)),
}))
type Decision = "approve" | "deny"

function callback(details: McpConsentDetails, decision: Decision, result: unknown) {
  if (!isDecision(result)) return
  const href = verifiedRedirect(details.redirectUri, result.redirectTo)
  if (!href) return
  const target = new URL(href)
  const query = target.searchParams
  if (target.username || target.password || target.hash || query.get("iss") !== location.origin ||
    query.get("state") !== details.state || ["iss", "state", "code", "error"].some(key => query.getAll(key).length > 1)) return
  if (decision === "approve") return query.get("code") && !query.has("error") ? href : undefined
  return query.get("error") === "access_denied" && !query.has("code") ? href : undefined
}

export async function mountMcpConsent(root: HTMLElement) {
  const node = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = "") => {
    const child = document.createElement(tag)
    child.textContent = text
    parent.append(child)
    return child
  }
  document.title = Copy.AUTHORIZE_AGENT + " · Smithers"
  const main = document.createElement("main")
  main.className = "cloud"
  root.replaceChildren(main)
  const brand = node(node(main, "header"), "a", "Smithers")
  brand.className = "cloud-back"
  brand.href = "/"
  const title = node(main, "h1", Copy.AUTHORIZE_AGENT)
  const status = node(main, "p", "Checking your account…")
  status.id = "mcp-consent-status"
  status.role = "status"
  const panel = node(main, "section")
  const params = new URLSearchParams(location.search)
  const signInFailed = params.get(SIGN_IN_FAILED_PARAM) === "failed"
  params.delete(SIGN_IN_FAILED_PARAM)
  const search = signInFailed ? "?" + params.toString() : location.search
  const returnTo = location.pathname + search
  const authorize = MCP_OAUTH_AUTHORIZE_ROUTE + search
  let submitted = false
  const stop = (message: string, recovery: "sign-in" | "review" | "restart" = "review") => {
    panel.replaceChildren()
    const signIn = recovery === "sign-in"
    status.role = signIn ? "status" : "alert"
    status.textContent = message
    if (recovery === "restart") {
      panel.remove()
      if (submitted) {
        status.tabIndex = -1
        status.focus()
      }
      return
    }
    const link = node(panel, "a", signIn ? SIGN_IN : Copy.REVIEW_REQUEST)
    link.href = signIn ? signInHref(returnTo) : returnTo
    link.className = "cloud-action"
    link.setAttribute("aria-describedby", status.id)
    if (submitted) link.focus()
  }
  const signedOut = () => stop(signInFailed ? SIGN_IN_FAILED : Copy.SIGN_IN_TO_AUTHORIZE, "sign-in")
  const request = (path: string, person?: string, decision?: Decision) => fetch(path, {
    // Send the origin for same-site consent checks without disclosing the OAuth query.
    credentials: "same-origin", cache: "no-store", redirect: "error", referrerPolicy: "origin",
    signal: AbortSignal.timeout(15_000),
    headers: {
      accept: "application/json",
      ...(person ? { [DEVICE_PERSON_HEADER]: person } : {}),
      ...(decision ? { "content-type": "application/json" } : {}),
    },
    ...(decision ? { method: "POST", body: JSON.stringify({ decision }) } : {}),
  })
  const refused = async (response: Response) => {
    if (response.status === 401) return signedOut()
    const body: unknown = await response.json().catch(() => null)
    const code = isRefusal(body) ? body.code : "unavailable"
    const invalid = ["invalid_request", "invalid_client", "invalid_scope", "invalid_redirect_uri"].includes(code)
    stop(Copy.errorText(code), invalid ? "restart" : "review")
  }
  try {
    const account = await request(SESSION_ROUTE)
    if (!account.ok) return await refused(account)
    const session: unknown = await account.json()
    if (isSignedOut(session)) return session.available === false ? stop("GitHub sign-in is unavailable.") : signedOut()
    if (!isSession(session)) return stop("Could not verify your GitHub account.")
    const response = await request(authorize, session.personId)
    if (!response.ok) return await refused(response)
    const details: unknown = await response.json()
    const query = new URLSearchParams(search)
    if (!isConsent(details) || details.scopes.length === 0 || details.login !== session.login ||
      details.clientId !== query.get("client_id") || details.redirectUri !== query.get("redirect_uri") ||
      details.state !== (query.get("state") || null) || details.codeChallenge !== query.get("code_challenge") ||
      !verifiedRedirect(details.redirectUri, details.redirectUri)) return stop(Copy.errorText("invalid_request"), "restart")

    const view = consentView(details)
    title.textContent = view.heading
    status.textContent = view.actor
    node(panel, "h2", Copy.AGENT_PERMISSIONS)
    const row = (label: string, value: string) => {
      const line = node(panel, "div")
      node(line, "span", label)
      node(line, "b", value)
    }
    row(Copy.REPOSITORY, view.repoScope)
    row(Copy.ROLE, view.roleLabel)
    row(Copy.ACCESS, view.scopes.join(" + "))
    row(Copy.RETURNS_TO, view.returnsTo)
    for (const [heading, entries] of [[Copy.ALLOWED, view.allowed], [Copy.BLOCKED, view.blocked]] as const) {
      if (!entries.length) continue
      node(node(panel, "div"), "h2", heading)
      const list = node(panel, "ul")
      for (const entry of entries) node(list, "li", entry)
    }
    const actions = node(panel, "div")
    const cancel = node(actions, "button", Copy.CANCEL)
    const approve = node(actions, "button", Copy.AUTHORIZE)
    const decide = async (decision: Decision) => {
      if (submitted) return
      submitted = true
      approve.disabled = cancel.disabled = true
      status.textContent = "Submitting your decision…"
      try {
        const result = await request(authorize, session.personId, decision)
        if (!result.ok) return await refused(result)
        const href = callback(details, decision, await result.json())
        if (!href) return stop(Copy.errorText("invalid_redirect") + " Start again from your agent.", "restart")
        status.textContent = Copy.REDIRECTING
        // Some browsers require another user gesture before opening an editor callback.
        actions.replaceChildren()
        const link = node(actions, "a", "Return to " + view.returnsTo)
        link.className = "cloud-action"
        link.href = href
        link.rel = "noreferrer"
        link.focus()
        link.click()
      } catch {
        stop("Could not confirm your decision. Start again from your agent.", "restart")
      }
    }
    cancel.onclick = () => void decide("deny")
    approve.onclick = () => void decide("approve")
  } catch {
    stop(Copy.errorText("unavailable"))
  }
}
