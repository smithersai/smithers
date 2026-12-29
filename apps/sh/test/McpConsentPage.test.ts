// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest"
import { DEVICE_PERSON_HEADER, SESSION_ROUTE } from "@smthrs/mvp/contracts/auth"
import { MCP_CONSENT_PATH, MCP_OAUTH_AUTHORIZE_ROUTE, type McpConsentDetails } from "../../mvp/src/features/mcp/contract.ts"
import { mountMcpConsent } from "../src/ui/McpConsentPage.ts"

const session = { signedIn: true, personId: "person-1", login: "alice" }
const details: McpConsentDetails = {
  clientId: "cli", clientName: "Local <b>CLI</b>", login: session.login, effectiveRole: "maintainer",
  redirectUri: "http://127.0.0.1:4555/callback", state: "a+b", codeChallenge: "z".repeat(43),
  codeChallengeMethod: "S256", repoScope: "github/evmts/tevm", scopes: ["mcp:read", "mcp:write"],
}
const searchFor = (redirectUri: string) => "?" + new URLSearchParams({
  response_type: "code", client_id: details.clientId, redirect_uri: redirectUri, state: details.state!,
  code_challenge: details.codeChallenge, code_challenge_method: "S256", repo: "evmts/tevm", scope: details.scopes.join(" "),
})
const search = searchFor(details.redirectUri)
const authorize = MCP_OAUTH_AUTHORIZE_ROUTE + search
const callback = (decision: "approve" | "deny", redirectUri = details.redirectUri) => redirectUri + "?" + new URLSearchParams({
  state: details.state!, iss: location.origin, ...(decision === "approve" ? { code: "one-time" } : { error: "access_denied" }),
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
  history.replaceState({}, "", "/")
})

async function review(account: Response, consent?: Response, decision?: Response, { extra = "", redirectUri = details.redirectUri } = {}) {
  const query = searchFor(redirectUri)
  history.replaceState({}, "", MCP_CONSENT_PATH + query + extra)
  const root = document.createElement("div")
  document.body.append(root)
  const navigate = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
  const calls: Array<{ path: string; init: RequestInit }> = []
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    calls.push({ path, init })
    if (path === SESSION_ROUTE) return account
    if (path === MCP_OAUTH_AUTHORIZE_ROUTE + query) return init.method === "POST" ? decision : consent
    throw Error("Unexpected route")
  })
  await mountMcpConsent(root)
  return { root, calls, navigate }
}

it("keeps the complete OAuth request through sign-in without starting a decision", async () => {
  const { root, calls } = await review(Response.json({ signedIn: false }))
  const signIn = root.querySelector<HTMLAnchorElement>("a.cloud-action")!
  expect(signIn.textContent).toBe("Sign in with GitHub")
  expect(signIn.pathname).toBe("/api/auth/sign-in")
  expect(new URL(signIn.href).searchParams.get("return")).toBe(MCP_CONSENT_PATH + search)
  expect(calls.map(call => call.path)).toEqual([SESSION_ROUTE])
  expect(root.querySelector("button")).toBeNull()
})

it("reports a failed sign-in and removes the failure marker for the retry", async () => {
  const { root } = await review(Response.json({ signedIn: false }), undefined, undefined, { extra: "&sign_in=failed" })
  expect(root.textContent).toContain("Couldn't sign in.")
  const retry = root.querySelector<HTMLAnchorElement>("a.cloud-action")!
  expect(new URL(retry.href).searchParams.get("return")).toBe(MCP_CONSENT_PATH + search)
})

it("names the receiving editor in the review and return link", async () => {
  const redirectUri = "vscode://callback/oauth/finish"
  const href = callback("approve", redirectUri)
  const { root, navigate } = await review(
    Response.json(session), Response.json({ ...details, redirectUri }), Response.json({ redirectTo: href }), { redirectUri },
  )
  expect(root.textContent).toContain("vscode://callback")
  root.querySelectorAll("button")[1]!.click()
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce())
  expect(root.querySelector("a.cloud-action")).toMatchObject({ textContent: "Return to vscode://callback", href })
})

it.each(["approve", "deny"] as const)("reviews the person, scope, role and destination before a single %s", async decision => {
  const href = callback(decision)
  const { root, calls, navigate } = await review(Response.json(session), Response.json(details), Response.json({ redirectTo: href }))
  expect(root.querySelector("h1")?.textContent).toContain(details.clientName)
  expect(root.querySelector("h1 b")).toBeNull()
  for (const text of ["alice (agent)", "evmts/tevm", "Maintainer", "Read + Write", "127.0.0.1:4555", "person-only"]) {
    expect(root.textContent).toContain(text)
  }
  expect(root.textContent).not.toContain(details.codeChallenge)
  expect(calls.map(call => call.path)).toEqual([SESSION_ROUTE, authorize])
  expect(navigate).not.toHaveBeenCalled()
  const buttons = [...root.querySelectorAll("button")]
  buttons.find(button => button.textContent === (decision === "approve" ? "Authorize" : "Cancel"))!.click()
  buttons.forEach(button => button.click())
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce())
  expect(calls.map(call => call.path)).toEqual([SESSION_ROUTE, authorize, authorize])
  for (const { init } of calls.slice(1)) {
    expect(init).toMatchObject({ credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "origin" })
    expect(new Headers(init.headers).get(DEVICE_PERSON_HEADER)).toBe(session.personId)
    expect(new Headers(init.headers).get("accept")).toBe("application/json")
  }
  expect(calls[2]!.init).toMatchObject({ method: "POST", body: JSON.stringify({ decision }) })
  expect(new Headers(calls[2]!.init.headers).get("content-type")).toBe("application/json")
  const fallback = root.querySelector<HTMLAnchorElement>("a.cloud-action")!
  expect(navigate.mock.contexts[0]).toBe(fallback)
  expect(fallback).toMatchObject({ textContent: "Return to 127.0.0.1:4555", href, rel: "noreferrer" })
  fallback.click()
  expect(calls.filter(call => call.init.method === "POST")).toHaveLength(1)
})

it.each([
  [{ signedIn: false, available: false }, details],
  [{ signedIn: true, login: session.login }, details],
  [session, { ...details, login: "bob" }],
  [session, { ...details, scopes: ["unknown"] }],
  [session, { ...details, clientId: "other" }],
  [session, { ...details, state: null }],
  [session, { ...details, redirectUri: "https://example.org/other" }],
  [session, { ...details, codeChallengeMethod: "plain" }],
  [session, null],
])("rejects incomplete or mismatched review data, case %#", async (account, data) => {
  const { root, navigate } = await review(Response.json(account), Response.json(data))
  expect(root.querySelector('[role="alert"]')).not.toBeNull()
  expect(root.querySelector("button")).toBeNull()
  expect(navigate).not.toHaveBeenCalled()
})

it.each(["invalid_request", "invalid_client", "invalid_scope", "invalid_redirect_uri"])(
  "does not link back to a rejected request (%s)", async code => {
    const { root } = await review(Response.json(session), Response.json({ code }, { status: 400 }))
    expect(root.querySelector('[role="alert"]')?.textContent).toContain("Start again from your agent")
    expect(root.querySelector("a.cloud-action, button")).toBeNull()
  },
)

it.each([
  { status: 401, code: "authentication", label: "Sign in with GitHub" },
  { status: 503, code: "unavailable", label: "Review request" },
])("focuses the recovery action after a $status submission", async ({ status, code, label }) => {
  const { root, navigate } = await review(Response.json(session), Response.json(details), Response.json({ code }, { status }))
  const cancel = root.querySelector("button")!
  cancel.focus()
  cancel.click()
  await vi.waitFor(() => expect(root.querySelector("button")).toBeNull())
  const recovery = root.querySelector<HTMLAnchorElement>("a.cloud-action")!
  expect(recovery.textContent).toBe(label)
  expect(document.activeElement).toBe(recovery)
  expect(recovery.getAttribute("aria-describedby")).toBe(root.querySelector("p")!.id)
  if (status === 503) expect(recovery.pathname + recovery.search).toBe(MCP_CONSENT_PATH + search)
  expect(navigate).not.toHaveBeenCalled()
})

it.each(["denied", "other host", "state", "issuer", "missing callback", "interrupted"])(
  "does not navigate on an invalid approval response (%s)", async problem => {
    const href = callback("approve")
    const targets: Record<string, string> = {
      denied: callback("deny"), "other host": href.replace("127.0.0.1", "localhost"),
      state: href + "&state=other", issuer: href.replace("iss=", "unexpected="),
    }
    const response = problem === "interrupted" ? new Response(null)
      : Response.json({ redirectTo: targets[problem] })
    const { root, navigate } = await review(Response.json(session), Response.json(details), response)
    root.querySelectorAll("button")[1]!.click()
    await vi.waitFor(() => expect(root.querySelector("button")).toBeNull())
    const alert = root.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("Start again from your agent")
    expect(document.activeElement).toBe(alert)
    expect(root.querySelector("a.cloud-action")).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  },
)
