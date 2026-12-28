/**
 * Remote BYOA MCP OAuth 2.1 + PKCE login and stdio-to-Streamable-HTTP bridge.
 * Connects stdio-only MCP clients to `https://smithers.sh/<owner>/<repo>/mcp` or `/api/mcp`
 * without storing model API keys on the server.
 * @since 1.0.0
 */

import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { lstatSync } from "node:fs"
import { isAbsolute } from "node:path"
import type { Readable, Writable } from "node:stream"
import * as CliError from "../CliError.ts"
import { browserCommand } from "../internal/OpenBrowser.ts"
import { listenForCallback } from "./McpCallback.ts"
import { forwardFrames, MAX_FRAME_BYTES, readBounded, writeLine } from "./McpRemoteStdio.ts"
import {
  checkTokenStore,
  findStoredToken,
  type StoredMcpToken,
  tokenPattern,
  tokenStorePath,
  writeStoredToken
} from "./McpTokenStore.ts"

export { type StoredMcpToken, tokenStorePath, writeStoredToken } from "./McpTokenStore.ts"

const DEFAULT_ORIGIN = "https://smithers.sh"
const DEFAULT_SCOPE = "mcp:read mcp:write"
const DEFAULT_CLIENT_NAME = "smithers-cli"
const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})\/[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/
/** How long a sign-in waits for each answer of the MCP server. */
const LOGIN_REQUEST_MS = 30_000

/**
 * Validates and normalizes an MCP origin (`https:` or loopback `http:`).
 *
 * @category mcp
 * @since 1.0.0
 */
export const normalizeOrigin = (raw: string | undefined): string => {
  const input = (raw ?? DEFAULT_ORIGIN).trim()
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new CliError.UsageError({ message: `Invalid MCP origin URL: ${input}` })
  }
  const loopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]"
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw new CliError.UsageError({
      message: "MCP origin must use https:// (or http://localhost for local development)"
    })
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new CliError.UsageError({ message: "MCP origin must not include credentials" })
  }
  return parsed.origin
}

/**
 * Validates an optional `owner/repo` string.
 *
 * @category mcp
 * @since 1.0.0
 */
export const normalizeRepo = (raw: string | undefined): string | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "")
  if (!REPO_PATTERN.test(trimmed)) {
    throw new CliError.UsageError({ message: `Invalid --repo "${raw}". Expected owner/name (e.g. evmts/voltaire).` })
  }
  return trimmed
}

/**
 * Resolves the Streamable HTTP endpoint for `origin` and optional `owner/name`.
 *
 * @category mcp
 * @since 1.0.0
 */
export const mcpEndpointUrl = (origin: string, repo?: string): string => {
  const cleanOrigin = normalizeOrigin(origin)
  const cleanRepo = normalizeRepo(repo)
  if (cleanRepo === undefined) return `${cleanOrigin}/api/mcp`
  const [owner, name] = cleanRepo.split("/") as [string, string]
  return `${cleanOrigin}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/mcp`
}

/**
 * Reads the most specific non-expired token for `(origin, repo)` (repo-pinned first, then global `*`).
 *
 * @category mcp
 * @since 1.0.0
 */
export const readStoredToken = (
  filePath: string,
  origin: string,
  repo?: string,
  nowMs = Date.now()
): StoredMcpToken | undefined => findStoredToken(filePath, normalizeOrigin(origin), normalizeRepo(repo) ?? null, nowMs)

const base64Url = (buf: Buffer): string =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")

const pkceS256 = (verifier: string): string => base64Url(createHash("sha256").update(verifier).digest())

/** Opens `url`, or does nothing: the caller printed it. */
const openInBrowser = (url: string, env: Readonly<Record<string, string | undefined>>): void => {
  const { args, command } = browserCommand(url, env, process.platform)
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" })
    // A missing program is reported here, after `spawn` returned.
    child.on("error", () => {})
    child.unref()
  } catch {
    // The printed URL is the way in.
  }
}

/**
 * Options for remote MCP OAuth 2.1 + PKCE login.
 *
 * @category mcp
 * @since 1.0.0
 */
export interface McpLoginOptions {
  readonly origin?: string | undefined
  readonly repo?: string | undefined
  readonly scope?: string | undefined
  readonly clientName?: string | undefined
  readonly noOpen?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly storePath?: string | undefined
  readonly env?: Record<string, string | undefined> | undefined
  readonly stderr?: { readonly write: (chunk: string) => unknown } | undefined
  readonly fetchImpl?: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined
  readonly openBrowser?: ((url: string) => void) | undefined
  readonly onAuthorizeUrl?: ((url: string) => void) | undefined
}

/**
 * Result of a completed remote MCP OAuth login.
 *
 * @category mcp
 * @since 1.0.0
 */
export interface McpLoginResult {
  readonly status: "authenticated"
  readonly origin: string
  readonly repo: string | null
  readonly scope: string
  readonly expiresAt: string | null
  readonly tokenStorePath: string
}

interface AuthServerMetadata {
  readonly authorization_endpoint: string
  readonly token_endpoint: string
  readonly registration_endpoint: string
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** One request of a sign-in: its status and its JSON body, `undefined` for a body that is no JSON object. */
const ask = async (
  fetchImpl: Fetch,
  url: string,
  init: RequestInit
): Promise<{ readonly status: number; readonly ok: boolean; readonly body: Readonly<Record<string, unknown>> }> => {
  try {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(LOGIN_REQUEST_MS) })
    const text = await readBounded(response, MAX_FRAME_BYTES) ?? ""
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
    return {
      status: response.status,
      ok: response.ok,
      body: typeof body === "object" && body !== null ? body as Record<string, unknown> : {}
    }
  } catch (error) {
    const slow = (error as { readonly name?: unknown } | undefined)?.name === "TimeoutError"
    throw Object.assign(
      new CliError.Refused({
        fault: "dependency",
        code: "mcp_server_unreachable",
        message: slow
          ? `${new URL(url).origin} did not answer within ${LOGIN_REQUEST_MS / 1000} seconds`
          : `Could not reach ${new URL(url).origin}`
      }),
      { cause: error }
    )
  }
}

const discoverAuthServer = async (origin: string, fetchImpl: Fetch): Promise<AuthServerMetadata> => {
  const { body, ok } = await ask(fetchImpl, `${origin}/.well-known/oauth-authorization-server`, {
    headers: { accept: "application/json", "user-agent": "smithers-cli/1.0" }
  })
  // The browser opens one of these and the token comes from another, so each is as safe as an origin must be.
  const endpoint = (name: keyof AuthServerMetadata, path: string): string => {
    const named = ok ? body[name] : undefined
    if (typeof named !== "string") return `${origin}${path}`
    const url = URL.parse(named)
    if (url === null) {
      throw new CliError.Refused({
        fault: "dependency",
        code: "mcp_metadata_invalid",
        message: `${origin} names an invalid ${name}`
      })
    }
    normalizeOrigin(`${url.protocol}//${url.host}`)
    return url.href
  }
  return {
    authorization_endpoint: endpoint("authorization_endpoint", "/api/mcp/oauth/authorize"),
    token_endpoint: endpoint("token_endpoint", "/api/mcp/oauth/token"),
    registration_endpoint: endpoint("registration_endpoint", "/api/mcp/oauth/register")
  }
}

/**
 * Runs OAuth 2.1 + PKCE S256 login against a Smithers MCP server using an ephemeral loopback callback
 * and stores the resulting `sma_` bearer token (`0600`) on disk without ever printing the secret.
 *
 * @category mcp
 * @since 1.0.0
 */
export const loginMcpRemote = async (options: McpLoginOptions = {}): Promise<McpLoginResult> => {
  const origin = normalizeOrigin(options.origin)
  const repo = normalizeRepo(options.repo) ?? null
  const scope = (options.scope ?? DEFAULT_SCOPE).trim() || DEFAULT_SCOPE
  const clientName = (options.clientName ?? DEFAULT_CLIENT_NAME).trim().slice(0, 120) || DEFAULT_CLIENT_NAME
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const stderr = options.stderr ?? process.stderr
  const filePath = options.storePath ?? tokenStorePath(options.env)
  const timeoutMs = options.timeoutMs ?? 300_000

  checkTokenStore(filePath)
  const metadata = await discoverAuthServer(origin, fetchImpl)
  const state = base64Url(randomBytes(24))
  const callback = await listenForCallback(state, timeoutMs)
  try {
    // Dynamic Client Registration (RFC 7591)
    const registered = await ask(fetchImpl, metadata.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "user-agent": "smithers-cli/1.0" },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [callback.redirectUri],
        token_endpoint_auth_method: "none"
      })
    })
    if (!registered.ok) {
      throw new CliError.Refused({
        fault: "dependency",
        code: "mcp_dcr_failed",
        message: `Dynamic client registration failed with HTTP ${registered.status}`
      })
    }
    const clientId = registered.body["client_id"]
    if (typeof clientId !== "string" || clientId.length === 0) {
      throw new CliError.Refused({
        fault: "dependency",
        code: "mcp_dcr_invalid",
        message: "Registration response did not include client_id"
      })
    }

    const codeVerifier = base64Url(randomBytes(32))
    const authorizeUrl = new URL(metadata.authorization_endpoint)
    authorizeUrl.searchParams.set("response_type", "code")
    authorizeUrl.searchParams.set("client_id", clientId)
    authorizeUrl.searchParams.set("redirect_uri", callback.redirectUri)
    authorizeUrl.searchParams.set("code_challenge", pkceS256(codeVerifier))
    authorizeUrl.searchParams.set("code_challenge_method", "S256")
    authorizeUrl.searchParams.set("scope", scope)
    authorizeUrl.searchParams.set("state", state)
    if (repo !== null) {
      authorizeUrl.searchParams.set("repo", repo)
      authorizeUrl.searchParams.set("resource", mcpEndpointUrl(origin, repo))
    }

    const authorizeHref = authorizeUrl.toString()
    options.onAuthorizeUrl?.(authorizeHref)
    stderr.write(`Authorize Smithers MCP in your browser:\n  ${authorizeHref}\n`)
    if (!options.noOpen) {
      if (options.openBrowser === undefined) openInBrowser(authorizeHref, options.env ?? process.env)
      else options.openBrowser(authorizeHref)
    }

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: callback.redirectUri,
      code: await callback.code,
      code_verifier: codeVerifier
    })
    const granted = await ask(fetchImpl, metadata.token_endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        "user-agent": "smithers-cli/1.0"
      },
      body: form.toString()
    })
    if (!granted.ok) {
      throw new CliError.Refused({
        fault: "dependency",
        code: "mcp_token_exchange_failed",
        message: `Token exchange failed with HTTP ${granted.status}`
      })
    }
    const { access_token: token, expires_in: expiresIn, scope: named } = granted.body
    if (typeof token !== "string" || !tokenPattern.test(token)) {
      throw new CliError.Refused({
        fault: "dependency",
        code: "mcp_token_invalid",
        message: "Token endpoint returned an unexpected access_token format"
      })
    }
    const expiresAt = typeof expiresIn === "number" && Number.isFinite(expiresIn)
      ? new Date(Date.now() + expiresIn * 1000).toISOString()
      : null
    const grantedScope = typeof named === "string" && named.trim() !== "" ? named : scope
    writeStoredToken(filePath, {
      origin,
      repo,
      token,
      scope: grantedScope,
      expiresAt,
      updatedAt: new Date().toISOString()
    })
    return { status: "authenticated", origin, repo, scope: grantedScope, expiresAt, tokenStorePath: filePath }
  } finally {
    await callback.close()
  }
}

/**
 * Options for the stdio-to-Streamable-HTTP MCP bridge.
 *
 * @category mcp
 * @since 1.0.0
 */
export interface McpServeOptions {
  /** Uses only an already redeemed agent grant, with no login or credential-store fallback. */
  readonly agentGrant?: { readonly token: string; readonly endpoint: URL }
  readonly origin?: string | undefined
  readonly repo?: string | undefined
  readonly token?: string | undefined
  readonly storePath?: string | undefined
  readonly env?: Record<string, string | undefined> | undefined
  readonly input?: Readable | undefined
  readonly output?: Writable | undefined
  readonly stderr?: { readonly write: (chunk: string) => unknown } | undefined
  readonly fetchImpl?: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined
  readonly signal?: AbortSignal | undefined
}

const isMessage = (value: unknown): boolean =>
  typeof value === "object" && value !== null && (value as { readonly jsonrpc?: unknown }).jsonrpc === "2.0"

/** `text` as one line, when it is a JSON-RPC message or a batch of them. */
const messageLine = (text: string): string | undefined => {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  const message = Array.isArray(value) ? value.length > 0 && value.every(isMessage) : isMessage(value)
  return message ? JSON.stringify(value) : undefined
}

/** The ids `frame` expects an answer to: its requests', not a notification's nor an answer's. */
const requestIds = (frame: unknown): ReadonlyArray<unknown> =>
  (Array.isArray(frame) ? frame : [frame]).flatMap((message: { readonly id?: unknown; readonly method?: unknown }) =>
    typeof message === "object" && message !== null && message.id !== undefined && message.method !== undefined
      ? [message.id]
      : []
  )

/**
 * Bridges newline-delimited JSON-RPC 2.0 on `stdin`/`stdout` to a remote Smithers Streamable HTTP MCP endpoint.
 *
 * @category mcp
 * @since 1.0.0
 */
export const serveMcpStdioBridge = async (options: McpServeOptions = {}): Promise<void> => {
  const origin = normalizeOrigin(options.origin)
  const repo = normalizeRepo(options.repo)
  const endpoint = options.agentGrant?.endpoint.href ?? mcpEndpointUrl(origin, repo)
  const env = options.env ?? process.env
  const filePath = options.storePath ?? tokenStorePath(env)
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  const stderr = options.stderr ?? process.stderr
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const resolveToken = (): string | undefined => {
    if (options.agentGrant !== undefined) return options.agentGrant.token
    const direct = options.token?.trim() || env["SMITHERS_MCP_TOKEN"]?.trim()
    if (direct && tokenPattern.test(direct)) return direct
    return readStoredToken(filePath, origin, repo)?.token
  }

  const handleFrame = async (raw: string, signal: AbortSignal): Promise<void> => {
    const trimmed = raw.trim()
    if (trimmed === "") return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      await writeLine(
        output,
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
      )
      return
    }
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      "user-agent": "smithers-cli/1.0"
    }
    const token = resolveToken()
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`

    const asked = requestIds(parsed)
    /** Answers every request of this frame with one error. A notification, or an answer of the client's, gets none. */
    const replyError = async (code: number, message: string, data?: { code: string }) => {
      if (signal.aborted || asked.length === 0) return
      const errors = asked.map((id) => ({ jsonrpc: "2.0", id, error: { code, message, data } }))
      await writeLine(output, JSON.stringify(Array.isArray(parsed) ? errors : errors[0]))
    }
    let status: number
    let text: string | undefined
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        ...(options.agentGrant === undefined ? {} : { redirect: "error" as const }),
        headers,
        body: trimmed,
        signal
      })
      status = response.status
      if (signal.aborted || status === 202) return
      if (status !== 401) text = await readBounded(response, MAX_FRAME_BYTES)
    } catch {
      return replyError(-32000, `Could not reach Smithers MCP endpoint at ${endpoint}`)
    }

    if (signal.aborted) return
    if (status !== 401) {
      // What a proxy, a gateway or a failing server says is no message of the protocol, whatever its status.
      const answer = text === undefined ? undefined : messageLine(text)
      if (answer !== undefined) return writeLine(output, answer)
      return replyError(
        -32000,
        text === undefined
          ? `Smithers MCP endpoint answered HTTP ${status} with more than ${MAX_FRAME_BYTES / 1024 / 1024} MiB`
          : `Smithers MCP endpoint answered HTTP ${status} without a JSON-RPC message`
      )
    }
    if (options.agentGrant !== undefined) return replyError(-32001, "Agent grant refused")
    const hint = repo === undefined
      ? `smthrs mcp login --origin ${origin}`
      : `smthrs mcp login --origin ${origin} --repo ${repo}`
    stderr.write(`Smithers MCP authentication required. Run: ${hint}\n`)
    return replyError(-32001, `Authentication required. Run "${hint}" to sign in.`, { code: "authentication" })
  }

  await forwardFrames(input, output, handleFrame, options.signal)
}

/** A dedicated local check can reuse a live Smithers login, only at its issuing origin.
 * Neither a declaration nor an arbitrary environment bearer can select that origin.
 * @category mcp
 * @since 1.0.0
 */
export const cacheFromLogin = (
  environment: Record<string, string | undefined>,
  repo = environment["SMITHERS_CACHE_LOGIN"]
) => {
  delete environment["SMITHERS_CACHE_LOGIN"]
  if (
    !repo || !REPO_PATTERN.test(repo) || environment["CI"] || environment["GITHUB_ACTIONS"] ||
    environment["SMITHERS_CACHE_DISCOVERY"] === "0"
  ) return undefined
  const file = tokenStorePath(environment)
  try {
    if (typeof process.getuid !== "function" || !isAbsolute(file)) return undefined
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 262144 || (info.mode & 0o077) !== 0 || info.uid !== process.getuid()) {
      return undefined
    }
    const login = readStoredToken(file, DEFAULT_ORIGIN, repo)
    if (
      !login || login.origin !== DEFAULT_ORIGIN || (login.repo !== null && login.repo.toLowerCase() !== repo) ||
      (login.expiresAt !== null && !Number.isFinite(Date.parse(login.expiresAt)))
    ) return undefined
    const scopes = login.scope.split(/\s+/)
    if (!scopes.includes("mcp:read")) return undefined
    return {
      cacheUrl: `${DEFAULT_ORIGIN}/api/repos/${repo}/peer-cache`,
      cacheHost: {
        peer: true,
        loginRepo: repo,
        read: () => login.token,
        write: () => scopes.includes("mcp:write") ? login.token : undefined
      }
    }
  } catch {
    return undefined
  }
}
