/**
 * The CLI's authenticated backend transport and shared command inputs.
 * @since 0.1.0
 */

import * as Redaction from "@smthrs/journal/Redaction"
import * as Data from "effect/Data"
import { homedir } from "node:os"
import { createInterface } from "node:readline/promises"
import { StringDecoder } from "node:string_decoder"
import type { Runtime } from "../../cli/ControlBridge.ts"
import { type Fault, Refused, UsageError } from "../../CliError.ts"
import { processHost, repoFromRemote, resolveRepo } from "../../commands/Open.ts"
import * as Delegate from "../../Delegate.ts"
import { packageVersion } from "../../Version.ts"
import * as Failure from "../Failure.ts"
import { pathSegment } from "./PathSegment.ts"
import { run } from "./Process.ts"
import { normalizeOrigin, Session } from "./Session.ts"

type CredentialResolution = Awaited<ReturnType<Session["require"]>>
type CredentialEntry = {
  readonly identity: string
  readonly controller: AbortController
  readonly promise: Promise<CredentialResolution>
  waiters: number
  settled: boolean
}
const requestCancelled = () => new Refused({ fault: "user", code: "cancelled", message: "API request cancelled" })

/**
 * @private
 * @since 1.0.0
 */
export type Values = Record<string, unknown>
/**
 * @private
 * @since 1.0.0
 */
export const object = (value: unknown): Values =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Values : {}
/**
 * @private
 * @since 1.0.0
 */
export const list = (value: unknown): Array<unknown> => Array.isArray(value) ? value : []
/**
 * @private
 * @since 1.0.0
 */
export const str = (value: unknown): string => value === undefined || value === null ? "" : String(value)
/**
 * @private
 * @since 1.0.0
 */
export const esc = (value: unknown): string => pathSegment(str(value))
/**
 * @private
 * @since 1.0.0
 */
export const query = (values: Values): string => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") search.set(key, str(value))
  }
  return search.size ? `?${search}` : ""
}
/**
 * @private
 * @since 1.0.0
 */
export const pick = (values: Values, keys: Array<string>): Values =>
  Object.fromEntries(
    keys.filter((key) => values[key] !== undefined).map((key) => [key.replaceAll("-", "_"), values[key]])
  )
/**
 * @private
 * @since 1.0.0
 */
export const positive = (value: unknown, label = "id"): number => {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n <= 0) throw new UsageError({ message: `Invalid ${label}` })
  return n
}
/** Parse backend data without retaining server bytes in diagnostic errors. */
/** @private
 * @since 1.0.0
 */
export const parseResponse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    throw new Refused({ fault: "infra", code: "backend_protocol", message: "API response was not valid JSON" })
  }
}

/** Bounds on one `--all` collection: pages requested and items held. */
const maximumPages = 100
const maximumItems = 10_000
/**
 * Reads cursor metadata without trusting a backend-provided destination.
 * @private
 * @since 1.0.0
 */
export const paginationCursor = (headers: Headers, current: URL): string => {
  const invalid = () =>
    new Refused({ fault: "infra", code: "backend_protocol", message: "API returned invalid pagination" })
  const link = headers.get("link") || ""
  const entries: Array<string> = []
  let start = 0, quoted = false, angle = false, escaped = false
  for (let index = 0; index < link.length; index++) {
    const char = link[index]
    if (escaped) escaped = false
    else if (quoted && char === "\\") escaped = true
    else if (!angle && char === "\"") quoted = !quoted
    else if (!quoted && char === "<") angle = true
    else if (!quoted && char === ">") angle = false
    else if (!quoted && !angle && char === ",") {
      entries.push(link.slice(start, index))
      start = index + 1
    }
  }
  if (quoted || angle || escaped) throw invalid()
  if (link) entries.push(link.slice(start))
  let next: string | undefined
  for (const entry of entries) {
    const parsed = /^\s*<([^<>]+)>\s*(.*)$/.exec(entry)
    if (!parsed) throw invalid()
    const rel = /(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(parsed[2]!)
    if (!(rel?.[1] ?? rel?.[2] ?? "").split(/\s+/).includes("next")) continue
    if (next !== undefined) throw invalid()
    let url: URL
    try {
      url = new URL(parsed[1]!, current)
    } catch {
      throw invalid()
    }
    if (
      url.origin !== current.origin || url.pathname !== current.pathname || url.username || url.password || url.hash ||
      url.searchParams.getAll("cursor").length !== 1
    ) throw invalid()
    next = url.searchParams.get("cursor")!
    if (!next) throw invalid()
  }
  // X-Next-Cursor is percent-encoded so a path cursor keeps its edge whitespace.
  const header = headers.get("x-next-cursor")
  let legacy: string | null = null
  if (header !== null) {
    try {
      legacy = decodeURIComponent(header)
    } catch {
      throw invalid()
    }
  }
  if (next !== undefined && legacy !== null && legacy !== next) throw invalid()
  const cursor = next ?? legacy ?? ""
  // C0/DEL control characters never belong in a cursor; spaces may, as in a path.
  const control = [...cursor].some((char) => char <= "\u001f" || char === "\u007f")
  if (cursor.length > 4096 || control) throw invalid()
  return cursor
}
/**
 * @private
 * @since 1.0.0
 */
export class APIError extends Data.TaggedError("/backend/APIError")<{
  readonly status: number
  readonly detail: Values
  readonly contentType: string
  readonly requestId: string
  readonly bodyPreview: string
  readonly message: string
  /** The origin the request went to, when the client knew it. */
  readonly origin?: string | undefined
  /** Whether the caller bypassed saved configuration for this request. */
  readonly explicitOrigin?: boolean | undefined
}> {
  constructor(
    status: number,
    detail: Values,
    method: string,
    path: string,
    headers: Headers,
    body = "",
    origin?: string,
    explicitOrigin = false
  ) {
    super({
      status,
      detail,
      origin,
      explicitOrigin,
      contentType: headers.get("content-type") || "",
      requestId: headers.get("x-request-id") || "",
      bodyPreview: body.slice(0, 512),
      message: `${method} ${path} -> ${status}: ${str(detail.message) || "Request failed"}${
        headers.get("x-request-id") ? ` [request ${headers.get("x-request-id")}]` : ""
      }`
    })
  }
}
// Whose problem each backend HTTP status is, and the sentence an operator
// reads when the backend sent none of its own.
const statusRefusal = (status: number): { fault: Fault; code: string; message: string } =>
  status === 401
    ? { fault: "user", code: "not_signed_in", message: "Not signed in. Run smithers auth login" }
    : status === 403
    ? { fault: "user", code: "forbidden", message: "Your login does not have access to this" }
    : status === 404
    ? { fault: "user", code: "not_found", message: "Not found" }
    : status === 409
    ? { fault: "wait", code: "conflict", message: "Another change is in progress; try again shortly" }
    : status === 423
    ? { fault: "wait", code: "locked", message: "This is locked by another operation; try again shortly" }
    : status === 425
    ? { fault: "wait", code: "too_early", message: "This is not ready yet; try again shortly" }
    : status === 429
    ? { fault: "infra", code: "rate_limited", message: "Smithers Cloud is busy. Not your fault; try again shortly" }
    : status >= 500
    ? { fault: "infra", code: "backend_unavailable", message: "Smithers Cloud did not answer. Not your fault" }
    : { fault: "user", code: "request_refused", message: "Smithers Cloud refused the request" }

/**
 * Attaches the inner failure as `cause`, where only `--verbose` prints it.
 * @private
 * @since 1.0.0-rc.1
 */
export const withCause = <E extends Error>(error: E, cause: unknown): E => {
  Object.defineProperty(error, "cause", { value: cause, configurable: true, writable: true, enumerable: false })
  return error
}

/**
 * The refusal an operator reads for one HTTP failure: an edge diagnostic or
 * the backend's own sentence, redacted and made inert for a terminal. The
 * method, path, and request id stay on the `APIError` as `cause`.
 * @private
 * @since 1.0.0-rc.1
 */
export const refusalOf = (
  error: APIError,
  redact: (value: unknown) => unknown = Redaction.redact,
  availabilityHint = ""
): Refused => {
  const contentType = error.contentType
  // An edge filter can return 403 without reaching backend authorization.
  // A request id or a backend JSON error keeps the authorization diagnosis.
  if (
    error.status === 403 && !error.requestId &&
    ((contentType !== "" && !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(contentType)) ||
      !(str(error.detail.message).trim() || str(error.detail.code).trim()))
  ) {
    // Redact before truncating so a secret crossing the preview boundary stays hidden.
    const preview = (value: string, maximum: number) =>
      Failure.terminalSafe(str(redact(value))).trim().slice(0, maximum)
    return withCause(
      new Refused({
        fault: "infra",
        code: "blocked_at_edge",
        httpStatus: error.status,
        message:
          `Smithers Cloud's edge blocked the request before it reached the backend, probably by content filtering (HTTP ${error.status}; ${
            preview(contentType, 80) || "unknown content type"
          }; body: ${preview(error.bodyPreview, 160) || "empty"})`
      }),
      error
    )
  }
  const refusal = statusRefusal(error.status)
  if (error.status === 400 && error.detail.code === "workspace_resources_exceeded") {
    refusal.code = "workspace_resources_exceeded"
  }
  const classes = ["user", "permission", "capacity", "github", "infra", "conflict", "never"] as const
  const category = classes.find((value) => value === error.detail.class)
  const code = str(error.detail.code)
  if (category !== undefined && /^[a-z][a-z0-9_]{0,127}$/.test(code)) {
    refusal.code = code
    refusal.fault = category === "permission" || category === "never" ?
      "policy"
      : category === "conflict"
      ? "wait"
      : category === "user"
      ? "user"
      : "infra"
  }
  const stated = Failure.terminalSafe(str(redact(str(error.detail.message)))).trim()
  // A 5xx with no sentence of its own names where it came from: a stale api_origin (a retired backend answering 502
  // to everything) otherwise reads as an outage of Smithers itself.
  if (!stated && error.status >= 500 && error.origin !== undefined && refusal.code === "backend_unavailable") {
    refusal.message = `Smithers Cloud at ${error.origin} did not answer (HTTP ${error.status})`
  }
  return withCause(
    new Refused({
      ...refusal,
      ...(category === undefined ? {} : { class: category }),
      httpStatus: error.status,
      message: (stated || refusal.message) + (error.status >= 500 ? availabilityHint : "")
    }),
    error
  )
}

/**
 * @private
 * @since 1.0.0
 */
export class Client {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: Session
  readonly runtime: Runtime
  readonly live: boolean
  private readonly secrets = new Set<string>()
  // One current resolution per exact origin, private to this command's Client.
  private readonly credentials = new Map<string, CredentialEntry>()
  // Whether a line is still arriving on each channel; the redactor holds it.
  private readonly outputPartial = { stdout: false, stderr: false }
  private readonly outputDecoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") }
  // The diagnostic rules plus this session's secrets; protect() appends to
  // them. Live output is redacted a line at a time, holding a value that spans
  // lines until it closes, and a line redactor reads these rules on every line.
  private readonly outputRules: Array<Redaction.Rule> = [...Redaction.diagnosticRules]
  private readonly outputRedactors = {
    stdout: Redaction.lineRedactor(this.outputRules),
    stderr: Redaction.lineRedactor(this.outputRules)
  }
  constructor(runtime: Runtime = {}, live = false, session?: Session) {
    this.runtime = runtime
    this.live = live
    this.env = runtime.environment ?? process.env
    this.session = session ?? new Session(this.env)
  }
  /** Whether this client acts for an agent: its environment or its process carries the delegate mark. */
  get delegated(): boolean {
    return Delegate.principalOf(this.env) === "agent"
  }
  get home() {
    return this.env.HOME || homedir()
  }
  protect(value: string) {
    if (!value || this.secrets.has(value)) return
    this.secrets.add(value)
    // Each line of a multi-line secret is protected on its own as well: live
    // output reaches the rules one line, or one held block, at a time.
    const lines = value.split(/\r?\n/).filter((line) => line !== value && line.length >= 8)
    for (const literal of [value, ...lines]) {
      this.outputRules.push({ id: "session", pattern: new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g") })
    }
  }
  redact(value: unknown) {
    // Everything this redacts reaches a terminal or an error message, never a
    // durable row, so it takes the diagnostic rules plus this session's secrets.
    return Redaction.redact(value, { rules: this.outputRules })
  }
  write(text: string) {
    ;(this.runtime.stderr ?? process.stderr).write(
      Failure.terminalSafeLines(str(this.redact(Failure.terminalSafeLines(text))))
    )
  }
  output(out: Buffer, err: Buffer) {
    if (!this.live) return
    this.outputChunk("stdout", out)
    this.outputChunk("stderr", err)
  }
  private outputChunk(channel: "stdout" | "stderr", chunk?: Buffer) {
    const decoder = this.outputDecoders[channel]
    const redactor = this.outputRedactors[channel]
    const segments = (chunk === undefined ? decoder.end() : decoder.write(chunk)).split("\n")
    const last = segments.pop()!
    const lines = segments.flatMap(redactor.line)
    if (last !== "") redactor.part(last)
    this.outputPartial[channel] = last !== "" || (segments.length === 0 && this.outputPartial[channel])
    // A stream that ends inside a line ends without a newline, as it arrived.
    let complete = true
    if (chunk === undefined) {
      complete = !this.outputPartial[channel]
      this.outputPartial[channel] = false
      lines.push(...redactor.flush())
    }
    if (lines.length) {
      ;(this.runtime[channel] ?? process[channel]).write(
        Failure.terminalSafeLines(str(this.redact(
          Failure.terminalSafeLines(`${lines.join("\n")}${complete ? "\n" : ""}`)
        )))
      )
    }
  }
  flushOutput() {
    if (!this.live) return
    this.outputChunk("stdout")
    this.outputChunk("stderr")
  }
  private originHint(origin?: string, explicitOrigin = false): string {
    if (explicitOrigin) {
      return `${origin === undefined ? "" : ` Request origin: ${origin}.`} Check the explicit request origin.`
    }
    const source = this.env.SMITHERS_API_ORIGIN ?
      "SMITHERS_API_ORIGIN"
      : this.env.SMITHERS_URL
      ? "SMITHERS_URL"
      : this.session.configPath
    return `${
      origin === undefined ? "" : ` Request origin: ${origin}.`
    } Check api_origin in ${source}; run \`smthrs config set api_origin <origin>\`.`
      + (source === this.session.configPath
        ? ` Legacy login file is ${this.session.authPath}.`
        : ` The environment override takes precedence over saved config.`)
  }
  /**
   * What a failed command reports: a backend HTTP failure as the `Refused`
   * its status names, any other designed failure with its tag and its
   * sentence redacted of this session's secrets. Undesigned failures retain
   * their generic classification and redact verbose detail as well.
   */
  failure(error: unknown): unknown {
    if (error instanceof APIError) {
      error = refusalOf(error, (value) => this.redact(value), this.originHint(error.origin, error.explicitOrigin))
    }
    if (!(error instanceof Error)) {
      return this.redact(Failure.terminalSafeValue(this.redact(error)))
    }
    const rawMessage = error.message
    const message = Failure.isDesigned(error)
      ? str(this.redact(Failure.sentence(error, (value) => this.redact(value))))
      : str(this.redact(Failure.terminalSafeLines(rawMessage)))
    const detail = Failure.operatorDetail(error)
    const stack = str(this.redact(detail))
    const name = str(this.redact(Failure.terminalSafe(error.name)))
    const tag = Failure.tagOf(error)
    const safeTag = tag === undefined ? undefined : str(this.redact(Failure.terminalSafe(tag)))
    if (message === error.message && stack === detail && safeTag === tag && name === error.name) return error
    // Keep the classification and contract fields, including frozen tagged
    // failures. Flatten causes into the sanitized stack so verbose reporters
    // cannot walk back into the original error's protected values.
    const descriptors = Object.getOwnPropertyDescriptors(error)
    descriptors.name = { value: name, configurable: true, writable: true }
    descriptors.message = { value: message, configurable: true, writable: true }
    descriptors.stack = { value: stack, configurable: true, writable: true }
    descriptors.cause = { value: undefined, configurable: true }
    if (safeTag !== undefined) descriptors._tag = { value: safeTag, enumerable: true, configurable: true }
    return Object.create(Object.getPrototypeOf(error), descriptors)
  }

  async exec(command: string, args: Array<string>, extra: NodeJS.ProcessEnv = {}, input?: string): Promise<string> {
    const result = await run(command, args, {
      env: { ...this.env, ...extra },
      input,
      timeoutMs: 120_000,
      signal: this.runtime.signal
    }).catch((error: Error) => {
      const timedOut = error.message.endsWith("timed out")
      throw withCause(
        new Refused({
          fault: "dependency",
          code: timedOut ? "tool_timed_out" : "tool_failed",
          message: timedOut ? `${command} failed (timed out)` : `${command} failed`
        }),
        error
      )
    })
    if (result.code !== 0) {
      throw withCause(
        new Refused({ fault: "dependency", code: "tool_failed", message: `${command} failed` }),
        {
          message: `Exit ${result.code}: ${
            Failure.terminalSafeLines(str(this.redact(Failure.terminalSafeLines(result.stderr)))).slice(-8192)
          }`
        }
      )
    }
    return result.stdout.trim()
  }
  /**
   * The repository from `value`, else the checkout's remote on this backend,
   * else — with `fallback` — the repository its origin names on those hosts.
   */
  repo(value?: unknown, fallback?: ReadonlySet<string>): string {
    const host = this.session.target().host.toLowerCase()
    const hosts = new Set([
      host,
      `ssh.${host}`,
      `api.${host}`,
      ...(["localhost", "127.0.0.1"].includes(host) ? ["smithers.sh", "ssh.smithers.sh", "api.smithers.sh"] : [])
    ])
    const explicit = str(value).trim()
    if (explicit) {
      const parsed = /^[\w.-]+\/[\w.-]+$/.test(explicit) ? explicit : repoFromRemote(explicit, hosts)
      if (!parsed || parsed.split("/").some((part) => part === "." || part === "..")) {
        throw new UsageError({ message: "Expected OWNER/REPO or a clone URL" })
      }
      return parsed.split("/").map(esc).join("/")
    }
    const local = processHost(this.env)
    let inferred: string
    try {
      inferred = resolveRepo(local, process.cwd(), hosts)
    } catch (error) {
      if (!fallback) throw error
      inferred = resolveRepo(local, process.cwd(), fallback, "origin")
    }
    return inferred.split("/").map(esc).join("/")
  }
  repoPath(value?: unknown) {
    return `/api/repos/${this.repo(value)}`
  }
  async confirm(yes: unknown, description: string) {
    if (yes === true) return
    if (!process.stdin.isTTY) {
      throw new UsageError({ message: `${description} requires --yes when stdin is not a TTY` })
    }
    const prompt = createInterface({ input: process.stdin, output: process.stderr })
    try {
      if (!/^(y|yes)$/i.test((await prompt.question(`Confirm ${description}? [y/N] `)).trim())) {
        throw new Refused({ fault: "user", code: "cancelled", message: "Operation cancelled" })
      }
    } finally {
      prompt.close()
    }
  }
  async stdin(label: string, allowEmpty = false): Promise<string> {
    let text = "", bytes = 0
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
    for await (const chunk of process.stdin) {
      bytes += Buffer.byteLength(chunk)
      text += typeof chunk === "string" ? decoder.decode() + chunk : decoder.decode(chunk, { stream: true })
      if (bytes > 4 * 1024 * 1024) {
        throw new Refused({ fault: "user", code: "input_too_large", message: `${label} exceeds 4 MiB` })
      }
    }
    text += decoder.decode()
    if (!allowEmpty && !text.trim()) throw new UsageError({ message: `${label} is required on stdin` })
    return text.trim()
  }
  async response(
    method: string,
    path: string,
    body?: unknown,
    options: {
      origin?: string
      /** A destination pinned internally from session configuration, as for pagination. */
      configuredOrigin?: boolean
      anonymous?: boolean
      token?: string
      headers?: Record<string, string>
      /** Exact signed webhook text, bypassing JSON serialization. */
      rawBody?: string
      stream?: boolean
      signal?: AbortSignal
    } = {}
  ): Promise<Response> {
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new UsageError({ message: "API path must start with /" })
    }
    if (
      this.session.managedFile &&
      (options.token != null ||
        Object.keys(options.headers ?? {}).some((key) =>
          ["authorization", "smithers-terminal-session"].includes(key.toLowerCase())
        ))
    ) {
      throw new Refused({
        fault: "user",
        code: "token_file_unavailable",
        message: "A managed terminal uses only its session credential"
      })
    }
    const origin = options.origin ?? this.session.target().api_url
    const explicitOrigin = options.origin !== undefined && options.configuredOrigin !== true
    // Explicit bounded signals also own cancellation cleanup after the command
    // signal aborts; retain that contract rather than poisoning the whole Client.
    const requestSignal = options.signal ?? this.runtime.signal
    if (requestSignal?.aborted) throw requestCancelled()
    const credential = !options.anonymous && options.token == null
      ? await this.credential(origin, requestSignal)
      : undefined
    if (this.delegated && credential !== undefined) refuseSavedLogin(credential.resolved.source)
    const token = options.anonymous ? undefined : options.token ?? credential?.resolved.token
    if (token) this.protect(token)
    const remember = (value: unknown) => {
      for (const [key, item] of Object.entries(object(value))) {
        if (
          typeof item === "string" && item &&
          (/token|password|secret/i.test(key) || key === "value" && path.includes("/secrets"))
        ) this.protect(item)
        else if (item && typeof item === "object") remember(item)
      }
    }
    const binary = body instanceof Uint8Array
    if (!binary) remember(body)
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      if (/authorization|token|secret/i.test(key)) this.protect(value.replace(/^(?:Bearer|token)\s+/i, ""))
    }
    // Attribution only: the host retains the credential's stored actor and via.
    // With no ambient agent, use metadata only for the selected saved credential.
    const via = this.env.CLAUDECODE === "1"
      ? "claude-code"
      : Object.entries(this.env).some(([key, value]) => key.startsWith("CODEX_") && value !== undefined)
      ? "codex"
      : credential && ["keyring", "smithers_auth_file"].includes(credential.resolved.source)
      ? str(this.session.record(origin)?.via) || undefined
      : undefined
    const headers = {
      "user-agent": `smithers-cli/${packageVersion}`,
      accept: options.stream ? "text/event-stream" : "application/json",
      ...(body === undefined && options.rawBody === undefined
        ? {}
        : {
          "content-type": options.rawBody === undefined && binary ? "application/octet-stream" : "application/json"
        }),
      ...(token ? { authorization: `token ${token}` } : {}),
      ...(token && via && !Object.keys(options.headers ?? {}).some((key) => key.toLowerCase() === "smithers-via")
        ? { "Smithers-Via": via }
        : {}),
      ...Object.fromEntries(
        Object.entries(options.headers ?? {}).filter(([key]) => !this.delegated || key.toLowerCase() !== "smithers-act")
      ),
      // The delegate states who it acts as on every request; no caller header removes or replaces the statement.
      ...(this.delegated ? { "Smithers-Act": "agent" } : {}),
      ...(token && this.session.terminalSession !== undefined
        ? { "Smithers-Terminal-Session": this.session.terminalSession }
        : {})
    }
    const signal = options.stream
      ? requestSignal
      : AbortSignal.any([AbortSignal.timeout(120_000), ...(requestSignal ? [requestSignal] : [])])
    const request = {
      method,
      headers,
      ...(options.rawBody !== undefined
        ? { body: options.rawBody }
        : body === undefined
        ? {}
        : { body: binary ? Buffer.from(body) : JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
      redirect: "error" as const
    }
    // credential() returned through an await. Serialize first, then fence at
    // HTTP admission with no intervening await or user-controlled body getter.
    if (requestSignal?.aborted) throw requestCancelled()
    if (credential !== undefined) {
      try {
        if (this.session.credentialIdentity(credential.origin) !== credential.entry.identity) {
          throw new Refused({
            fault: "wait",
            code: "credentials_changing",
            message: "Login changed while preparing the request. Try again"
          })
        }
      } catch (cause) {
        if (this.credentials.get(credential.origin) === credential.entry) this.credentials.delete(credential.origin)
        throw cause
      }
    }
    const response = await (this.runtime.fetch ?? fetch)(`${origin}${path}`, request).catch((error: unknown) => {
      if (requestSignal?.aborted) {
        throw withCause(new Refused({ fault: "user", code: "cancelled", message: "API request cancelled" }), error)
      }
      if (signal?.aborted || error instanceof Error && error.name === "TimeoutError") {
        throw withCause(
          new Refused({
            fault: "infra",
            code: "backend_timed_out",
            message: `Smithers API at ${origin} timed out.${this.originHint(undefined, explicitOrigin)}`
          }),
          error
        )
      }
      throw withCause(
        new Refused({
          fault: "infra",
          code: "backend_unavailable",
          message: `Cannot reach Smithers API at ${origin}.${this.originHint(undefined, explicitOrigin)}`
        }),
        error
      )
    })
    if (
      response.status === 401 && credential !== undefined &&
      !Object.keys(options.headers ?? {}).some((key) => key.toLowerCase() === "authorization") &&
      this.credentials.get(credential.origin) === credential.entry
    ) {
      this.credentials.delete(credential.origin)
      this.session.invalidateCredential(credential.origin, credential.entry.identity)
    }
    if (!response.ok) {
      let detail: Values = {}
      let text = ""
      try {
        text = await this.text(response)
        detail = object(JSON.parse(text))
      } catch { /* use status */ }
      throw new APIError(response.status, detail, method, path, response.headers, text, origin, explicitOrigin)
    }
    return response
  }
  private async credential(origin: string, signal: AbortSignal | undefined): Promise<{
    origin: string
    entry: CredentialEntry
    resolved: CredentialResolution
  }> {
    const canonical = normalizeOrigin(origin)
    // No HTTP has begun: a racing login may replace a lookup, but continuous
    // credential churn must still give a finite, fail-closed result.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw requestCancelled()
      const identity = this.session.credentialIdentity(canonical)
      let entry = this.credentials.get(canonical)
      if (entry?.identity !== identity) {
        this.credentials.delete(canonical)
        const controller = new AbortController()
        const created: CredentialEntry = {
          identity,
          controller,
          waiters: 0,
          settled: false,
          promise: this.session.require(canonical, controller.signal).then((resolved) => {
            created.settled = true
            return resolved
          }, (cause) => {
            created.settled = true
            if (this.credentials.get(canonical) === created) this.credentials.delete(canonical)
            throw cause
          })
        }
        this.credentials.set(canonical, created)
        // The last waiter can leave before the native process reports its abort.
        void created.promise.catch(() => {})
        entry = created
      }
      const current = entry
      current.waiters++
      try {
        const resolved = await new Promise<CredentialResolution>((done, failed) => {
          const abort = () => failed(requestCancelled())
          signal?.addEventListener("abort", abort, { once: true })
          current.promise.then((value) => {
            signal?.removeEventListener("abort", abort)
            if (signal?.aborted) failed(requestCancelled())
            else done(value)
          }, (cause) => {
            signal?.removeEventListener("abort", abort)
            failed(cause)
          })
          if (signal?.aborted) abort()
        })
        if (signal?.aborted) throw requestCancelled()
        if (this.session.credentialIdentity(canonical) !== identity) {
          if (this.credentials.get(canonical) === current) this.credentials.delete(canonical)
          continue
        }
        return { origin: canonical, entry: current, resolved }
      } finally {
        current.waiters--
        if (!current.settled && current.waiters === 0) {
          if (this.credentials.get(canonical) === current) this.credentials.delete(canonical)
          current.controller.abort()
        }
      }
    }
    throw new Refused({
      fault: "wait",
      code: "credentials_changing",
      message: "Login changed while preparing the request. Try again"
    })
  }
  async text(response: Response, maximum = 4 * 1024 * 1024): Promise<string> {
    const chunks: Array<Uint8Array> = []
    let size = 0
    if (response.body) {
      for await (const chunk of chunksOf(response.body)) {
        size += chunk.length
        if (size > maximum) {
          throw new Refused({ fault: "infra", code: "backend_protocol", message: "API response exceeds maximum size" })
        }
        chunks.push(chunk)
      }
    }
    return Buffer.concat(chunks).toString("utf8")
  }
  async request(
    method: string,
    path: string,
    body?: unknown,
    options?: Parameters<Client["response"]>[3]
  ): Promise<unknown> {
    const response = await this.response(method, path, body, options)
    const text = await this.text(response)
    return text.trim() ? parseResponse(text) : null
  }
  async pages(path: (cursor: string) => string, cursor = "", all = false, key = "items"): Promise<unknown> {
    const items: Array<unknown> = [], seen = new Set<string>()
    const origin = this.session.target().api_url
    do {
      if (seen.has(cursor)) {
        throw new Refused({ fault: "infra", code: "backend_protocol", message: "API repeated a pagination cursor" })
      }
      seen.add(cursor)
      const requestPath = path(cursor)
      const response = await this.response("GET", requestPath, undefined, { origin, configuredOrigin: true })
      const data: unknown = parseResponse(await this.text(response))
      cursor = paginationCursor(response.headers, new URL(requestPath, origin))
      if (cursor && seen.has(cursor)) {
        throw new Refused({ fault: "infra", code: "backend_protocol", message: "API repeated a pagination cursor" })
      }
      if (!all) return cursor ? { [key]: data, next_cursor: cursor } : data
      if (!Array.isArray(data)) {
        throw new Refused({ fault: "infra", code: "backend_protocol", message: "API returned an invalid page" })
      }
      for (const item of data) items.push(item)
      if (cursor && (seen.size >= maximumPages || items.length >= maximumItems)) {
        throw new Refused({
          fault: "user",
          code: "pagination_limit",
          message:
            `Stopped after ${items.length} items in ${seen.size} pages. Narrow the list with filters or use --limit and --cursor`
        })
      }
    } while (cursor)
    return items
  }
  async events(
    path: string,
    stop = "done",
    terminalStatuses: Array<string> = [],
    defaultType = "log"
  ): Promise<Array<unknown>> {
    const response = await this.response("GET", path, undefined, { stream: true })
    const events: Array<unknown> = []
    let buffer = "", retainedBytes = 0
    if (!response.body) return events
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    try {
      while (true) {
        const chunk = await reader.read()
        buffer = (buffer + (chunk.done ? "\n\n" : chunk.value)).replaceAll("\r\n", "\n")
        if (buffer.length > 4 * 1024 * 1024) {
          throw new Refused({ fault: "infra", code: "backend_protocol", message: "Event exceeds maximum size" })
        }
        let end: number
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const lines = buffer.slice(0, end).split("\n")
          buffer = buffer.slice(end + 2)
          const raw = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join(
            "\n"
          )
          if (!raw) continue
          const type = lines.find((line) => line.startsWith("event:"))?.slice(6).trim() || defaultType
          let data: unknown = raw
          try {
            data = JSON.parse(raw)
          } catch { /* plain text event */ }
          const id = lines.find((line) => line.startsWith("id:"))?.slice(3).trim()
          retainedBytes += Buffer.byteLength(raw) + Buffer.byteLength(type) + Buffer.byteLength(id ?? "")
          if (events.length >= maximumItems || retainedBytes > 4 * 1024 * 1024) {
            throw new Refused({
              fault: "infra",
              code: "backend_protocol",
              message: "Event stream exceeds retention limit"
            })
          }
          events.push({ type, data, ...(id ? { id } : {}) })
          this.write(`${str(object(data).content ?? object(data).status ?? raw)}\n`)
          if (type === stop || terminalStatuses.includes(str(object(data).status))) return events
        }
        if (chunk.done) break
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    return events
  }
}

/**
 * Decision 0017 §9: a delegate uses only a credential handed to its own
 * process. The person's saved login (keyring, login file, config) is never a
 * fallback, so this refuses one before anything is sent.
 *
 * @private
 * @since 1.0.0
 */
export const refuseSavedLogin = (source: string): void => {
  if (["env", "token_file"].includes(source)) return
  throw new Refused({
    fault: "policy",
    code: "delegate_credential_required",
    message:
      "An agent cannot use the saved personal login. Give it a credential issued for the agent in SMITHERS_TOKEN."
  })
}
/** @private
 * @since 1.0.0
 */
export async function* chunksOf(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      yield chunk.value
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
}
