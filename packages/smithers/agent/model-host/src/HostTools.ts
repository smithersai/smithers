/**
 * The app agent's tools on the host (spec §15.1.3, §15.1.4). A host-owned
 * turn, one whose request offers no tools of its own, is offered the app
 * agent's one tool, `commands`, and the host runs its calls between model
 * legs: the browser executes none of them. A request that offers tools keeps
 * executing them itself, so the two never share a turn.
 *
 * Commands use the generated catalog shared with the CLI. The host binds
 * file reads to the turn's mirrored source, `docs` to the pages its build
 * bundles, HTTP commands to the public API with a generation-bound
 * bearer, and UI-only flows to the author's own screen as instructions. An
 * account conversation on Smithers Cloud has no install API: there a new flow
 * is asked for with its form on the author's screen. The server rechecks the
 * author's permission and owns confirmations. Commands without a transport
 * are not offered. No repository code runs in this host.
 *
 * @since 1.0.0-rc.0
 */

import type { ModelStep } from "@smthrs/agent"

import { type CatalogDescriptor, catalogDescriptors } from "@smthrs/cli/Catalog"
import { type CatalogHttpRequest, catalogRequest } from "@smthrs/cli/CatalogRequest"
import { digestSync } from "@smthrs/crypto"
import type { Model, ModelError } from "@smthrs/model"
import {
  AgentCommands,
  type AgentContext,
  AgentInstructions,
  AgentToolResult,
  type Cards,
  DocsPages,
  FileList,
  FileRead,
  FlowCard,
  FlowEdit,
  HomeCard,
  type NativeAgent,
  TodoCard,
  TodoCommands,
  UiInstruction
} from "@smthrs/rpc"
import { Clock, Duration, Effect } from "effect"
import { z } from "zod"
import type { DurableChatGrant } from "./DurableChatProducer.ts"
import type { HostDiagnostics } from "./HostDiagnostics.ts"
import { CHAT_CALLBACK_DEADLINE_MS } from "./internal/CallbackDeadline.ts"
import { runModelTurn } from "./ModelTurnHost.ts"
import type { FrameWriter, HeldToolCall, ModelTurnOptions } from "./ModelTurnHost.ts"

/**
 * The producer callback a host tool reads the turn's source through.
 *
 * @category protocol
 * @since 1.0.0-rc.0
 */
export const SOURCE_READ_PATH = "/internal/chat/source/read"

/**
 * The producer callback a host tool lists the turn's source directories through.
 *
 * @category protocol
 * @since 1.0.0-rc.0
 */
export const SOURCE_LIST_PATH = "/internal/chat/source/list"

/**
 * Whether the host runs this turn's tool calls: its request offers no tools.
 *
 * @category predicates
 * @since 1.0.0-rc.0
 */

const SourceFileSchema = z.object({
  repository: z.string().min(1),
  path: z.string().min(1),
  commit: z.string().min(1),
  content: z.string(),
  binary: z.boolean()
}).strict()

/**
 * One file the producer read from the turn's mirrored main.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type SourceFile = z.infer<typeof SourceFileSchema>

/**
 * A source read's answer: the file, or the refusal code the callback stated.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type SourceAnswer = { readonly file: SourceFile } | { readonly code: string }

/**
 * Reads one path of the turn's source.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type SourceRead = (path: string) => Effect.Effect<SourceAnswer>

const SourceDirectorySchema = z.object({
  repository: z.string().min(1),
  path: z.string(),
  commit: z.string().min(1),
  entries: z.array(z.object({ name: z.string().min(1), kind: z.enum(["file", "dir"]) }).strict()),
  truncated: z.boolean()
}).strict()

/**
 * One directory the producer listed on the turn's mirrored main.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type SourceDirectory = z.infer<typeof SourceDirectorySchema>

/**
 * A source listing's answer: the directory, or the refusal code the callback stated.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type SourceListing = { readonly directory: SourceDirectory } | { readonly code: string }

/**
 * Lists one directory of the turn's source; the empty path is its root.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type SourceList = (path: string) => Effect.Effect<SourceListing>

/**
 * An API call's answer: the route's own status and body, or the refusal code
 * the transport stated before receiving a valid answer.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type ApiAnswer = { readonly status: number; readonly body: unknown } | { readonly code: string }

/**
 * Calls one install API route with the turn's generation-bound credential.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export type ApiCall = (
  path: string,
  request?: {
    readonly method: CatalogHttpRequest["method"]
    readonly body?: Record<string, unknown>
    readonly idempotencyKey?: string
  }
) => Effect.Effect<ApiAnswer>

/**
 * The source callbacks and public API transport used by host-owned commands,
 * and the docs pages the host's build bundles, in their table-of-contents
 * order. A host without pages offers no `docs`.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export interface HostTransport {
  readonly read: SourceRead
  readonly list: SourceList
  readonly api: ApiCall
  readonly docs?: ReadonlyArray<DocsPages.DocsPage> | undefined
}

const utf8 = new TextEncoder()

/** A callback refusal's code, or the status it answered without one. */
const refusalCode = (response: Response, body: unknown): string =>
  typeof body === "object" && body !== null && "code" in body && typeof body.code === "string"
    ? body.code
    : `status_${response.status}`

/** Reads and cancels a bounded JSON response, counting actual UTF-8 bytes. */
const readCallbackJson = async (response: Response): Promise<unknown | undefined> => {
  if (response.body === null) return undefined
  const reader = response.body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
  let raw = "", bytes = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > 4 * 1024 * 1024) return undefined
      raw += decoder.decode(chunk.value, { stream: true })
    }
    raw += decoder.decode()
    return JSON.parse(raw) as unknown
  } catch {
    return undefined
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** Ends an unanswered callback at the deadline: interruption aborts its request and body read. */
const withinCallbackDeadline = <A>(
  call: Effect.Effect<A | { readonly code: string }>
): Effect.Effect<A | { readonly code: string }> =>
  Effect.timeoutOrElse(call, {
    duration: Duration.millis(CHAT_CALLBACK_DEADLINE_MS),
    orElse: () => Effect.succeed({ code: "timed_out" })
  })

/**
 * Posts one producer callback with the grant's capability. A callback that
 * fails states `unreachable`; one that has not answered, body included, within
 * the callback deadline states `timed_out`, and its request is aborted.
 */
const callback = <A>(
  callbackBaseUrl: string,
  grant: DurableChatGrant,
  fetchImpl: NativeAgent.FetchLike,
  path: string,
  body: Record<string, unknown>,
  answer: (response: Response, body: unknown) => A | { readonly code: string }
): Effect.Effect<A | { readonly code: string }> =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetchImpl(new URL(path, callbackBaseUrl), {
        method: "POST",
        redirect: "manual",
        signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${grant.token}` },
        body: JSON.stringify({ turnId: grant.turnId, generation: grant.generation, ...body })
      })
      if (response.status >= 300 && response.status < 400 || response.redirected) {
        await response.body?.cancel()
        return { code: "call_refused" }
      }
      const parsed = await readCallbackJson(response)
      return response.ok ? answer(response, parsed) : { code: refusalCode(response, parsed) }
    },
    catch: () => ({ code: "unreachable" })
  }).pipe(Effect.catch((refused) => Effect.succeed(refused)), withinCallbackDeadline)

/**
 * The source read callback for one producer generation. Its capability is the
 * grant's producer token, so a read ends with the turn.
 *
 * @category constructors
 * @since 1.0.0-rc.0
 */
export const sourceReader =
  (callbackBaseUrl: string, grant: DurableChatGrant, fetchImpl: NativeAgent.FetchLike): SourceRead => (path) =>
    callback(callbackBaseUrl, grant, fetchImpl, SOURCE_READ_PATH, { path }, (_response, body): SourceAnswer => {
      const parsed = SourceFileSchema.safeParse(body)
      return parsed.success ? { file: parsed.data } : { code: "invalid_answer" }
    })

/**
 * The source list callback for one producer generation, on the read callback's terms.
 *
 * @category constructors
 * @since 1.0.0-rc.0
 */
export const sourceLister =
  (callbackBaseUrl: string, grant: DurableChatGrant, fetchImpl: NativeAgent.FetchLike): SourceList => (path) =>
    callback(callbackBaseUrl, grant, fetchImpl, SOURCE_LIST_PATH, { path }, (_response, body): SourceListing => {
      const parsed = SourceDirectorySchema.safeParse(body)
      return parsed.success ? { directory: parsed.data } : { code: "invalid_answer" }
    })

/**
 * Call the public API with the generation-bound bearer, at the same pinned
 * loopback origin as the producer. Redirects never receive the credential.
 *
 * @category constructors
 * @since 1.0.0-rc.0
 */
export const apiCaller =
  (callbackBaseUrl: string, grant: DurableChatGrant, fetchImpl: NativeAgent.FetchLike): ApiCall => (path, request) =>
    Effect.tryPromise({
      try: async (signal): Promise<ApiAnswer> => {
        if (grant.api === undefined) return { code: "forbidden" }
        const origin = new URL(callbackBaseUrl)
        const target = new URL(path, origin)
        if (
          !path.startsWith("/api/") || path.includes("\\") || target.origin !== origin.origin ||
          !target.pathname.startsWith("/api/") || target.hash !== ""
        ) return { code: "call_refused" }
        const method = request?.method ?? "GET"
        if (method !== "GET" && !request?.idempotencyKey) return { code: "call_refused" }
        const token = grant.api.token
        const installOrigin = new URL(grant.installOrigin ?? callbackBaseUrl)
        const response = await fetchImpl(target, {
          method,
          ...(method === "GET" ? {} : { body: JSON.stringify(request?.body ?? {}) }),
          signal,
          redirect: "manual",
          // The private listener reaches the same install router as the public
          // loopback address. EffectiveOrigin trusts forwarding only from loopback.
          headers: {
            authorization: `Bearer ${token}`,
            "Smithers-Via": "smithers",
            "X-Forwarded-Host": installOrigin.host,
            "X-Forwarded-Proto": installOrigin.protocol.slice(0, -1),
            ...(method === "GET"
              ? {}
              : { "Content-Type": "application/json", "Idempotency-Key": request!.idempotencyKey! })
          }
        })
        if (response.status >= 300 && response.status < 400 || response.redirected) {
          await response.body?.cancel()
          return { code: "call_refused" }
        }
        if (response.body === null) {
          return response.status === 204 && method !== "GET"
            ? { status: 204, body: null }
            : { code: "invalid_answer" }
        }
        const parsed = await readCallbackJson(response)
        if (parsed === undefined) return { code: "invalid_answer" }
        // Normalize escapes before removing a reflected capability.
        const body: unknown = JSON.parse(JSON.stringify(parsed).split(token).join("[redacted]"))
        return { status: response.status, body }
      },
      catch: () => ({ code: "unreachable" })
    }).pipe(Effect.catch((refused) => Effect.succeed(refused)), withinCallbackDeadline)

const MAX_SHOWN_PATH = 200

/** A path as a sentence quotes it: whole when short, its head otherwise. */
const shown = (path: string): string => path.length > MAX_SHOWN_PATH ? `${path.slice(0, MAX_SHOWN_PATH)}…` : path

/** What the model and the conversation are told when a read does not answer a file. */
const refusalText = (path: string, code: string): string => {
  switch (code) {
    case "source_not_ready":
      return "The repository's source isn't ready yet: setup is still mirroring main. Ask again once Source ready shows in setup."
    case "path_refused":
      return `${
        shown(path)
      } is not a path inside this repository. Name a file by its path from the repository root, for example src/index.ts.`
    case "forbidden":
      return "The person who asked can't read this repository."
    case "not_found":
      return `${shown(path)} is not a file on main.`
    case "too_large":
      return `${shown(path)} is larger than the repository read limit, so it is not shown.`
    default:
      return "The repository read did not answer. Ask again."
  }
}

/** What one command answered: the cards it shows and the model's copy, or the refusal both are told. */
type Outcome = {
  readonly cards: ReadonlyArray<Cards.Card>
  readonly value: string
  readonly ui?: UiInstruction.UiInstructionFrame
} | { readonly refusal: string }

/** One command bound to this turn: it runs with the call's argument text and ordinal. */
type BoundRun = (args: string | undefined, ordinal: number) => Effect.Effect<Outcome>

/**
 * A host command's binding to this turn: undefined when the turn's grant
 * cannot run it, so it is neither offered nor listed.
 */
type Bind = (grant: DurableChatGrant, transport: HostTransport) => BoundRun | undefined

/**
 * A path as the turn's repository names it. The turn reads one repository, so a path that starts with that
 * repository's own name (`owner/repo/src`, `/owner/repo`) or with `./`, and the root written as `.` or `/`, name the
 * same entry as the path without them; slashes around it are dropped. `""` is the root. A model writes each of
 * these, and refusing them only spends its tool calls.
 */
const repositoryPath = (repository: string, path: string): string => {
  const bare = path.replace(/^\/+/u, "")
  const relative = bare === repository
    ? ""
    : bare.startsWith(`${repository}/`)
    ? bare.slice(repository.length + 1)
    : bare
  return relative.replace(/^(?:\.\/|\/)+/u, "").replace(/^\.$/u, "").replace(/\/+$/u, "")
}

/** Whether a repository token names the turn's repository, as owner/repo or by its name alone. */
const namesRepository = (repository: string, repo: string): boolean =>
  repo === repository || repo === repository.slice(repository.indexOf("/") + 1)

/** `file` on the turn's mirrored main. */
const filesRead: Bind = (grant, { read }) => {
  const repository = grant.source?.repository
  if (repository === undefined) return undefined
  return (args, ordinal) =>
    Effect.gen(function*() {
      const input = FileRead.parseFileReadArgs(args)
      if ("error" in input) return { refusal: input.error }
      const { repo, ref, line, column } = input.payload
      if (repo !== undefined && !namesRepository(repository, repo)) {
        return { refusal: `This question reads ${repository} only; name a file in it.` }
      }
      const path = repositoryPath(repository, input.payload.path)
      if (path === "") return { refusal: "file needs a file path" }
      if (ref !== undefined) return { refusal: "This question reads main only; ask without --ref." }
      const answer = yield* read(path)
      if (!("file" in answer)) return { refusal: refusalText(path, answer.code) }
      const { file } = answer
      const { card, value } = FileRead.fileReadCard(
        {
          repo: file.repository,
          path: file.path,
          content: file.content,
          binary: file.binary,
          readAt: { changeId: null, commitId: file.commit, source: "head" },
          ...(line === undefined ? {} : { line }),
          ...(column === undefined ? {} : { column })
        },
        ordinal,
        yield* Clock.currentTimeMillis
      )
      return { cards: [card], value }
    })
}

/** What the model and the conversation are told when a listing does not answer a directory. */
const listRefusalText = (path: string, code: string): string => {
  switch (code) {
    case "path_refused":
      return `${
        shown(path)
      } is not a path inside this repository. Name a directory by its path from the repository root, for example src, or list the root with no path.`
    case "not_found":
      return `${shown(path)} is not a directory on main.`
    default:
      return refusalText(path, code)
  }
}

/** `files.list` on the turn's mirrored main. */
const filesList: Bind = (grant, { list }) => {
  const repository = grant.source?.repository
  if (repository === undefined) return undefined
  return (args, ordinal) =>
    Effect.gen(function*() {
      const input = FileList.parseFileListArgs(args)
      if ("error" in input) return { refusal: input.error }
      const { repo } = input.payload
      if (repo !== undefined && !namesRepository(repository, repo)) {
        return { refusal: `This question reads ${repository} only; name a directory in it.` }
      }
      const path = repositoryPath(repository, input.payload.path)
      const answer = yield* list(path)
      if (!("directory" in answer)) return { refusal: listRefusalText(path, answer.code) }
      const { directory } = answer
      const { card, value } = FileList.fileListCard(
        {
          repo: directory.repository,
          path: directory.path,
          entries: directory.entries,
          truncated: directory.truncated,
          readAt: { changeId: null, commitId: directory.commit, source: "head" }
        },
        ordinal,
        yield* Clock.currentTimeMillis
      )
      return { cards: [card], value }
    })
}

/** Decode model arguments against the same generated payload schema as the CLI. */
const commandPayload = (row: CatalogDescriptor, args: string | undefined): Record<string, unknown> => {
  const text = (args ?? "").trim()
  let input: unknown = {}
  const properties = (row.payload.schema.properties ?? {}) as Record<string, unknown>
  const keys = Object.keys(properties)
  if (text.startsWith("{")) input = JSON.parse(text)
  else if (text !== "") {
    if (keys.includes("n")) {
      const match = /^T([1-9]\d*)(?:\s+([\s\S]+))?$/u.exec(text)
      if (match === null) throw new Error("Expected Tn or a JSON payload")
      input = { n: Number(match[1]) }
      if (match[2] !== undefined) {
        const tail = ["answer", "text", "direction"].find((key) => keys.includes(key))
        if (tail === undefined) throw new Error("Unexpected arguments")
        ;(input as Record<string, unknown>)[tail] = match[2]
      }
    } else if (keys.includes("text")) input = { text }
    else if (keys.length === 1) input = { [keys[0]!]: text }
    else throw new Error("Use a JSON object matching the command payload")
  }
  // Only declared payload fields reach the shared HTTP encoder.
  return z.fromJSONSchema(
    {
      ...row.payload.schema,
      $defs: row.payload.definitions,
      additionalProperties: false
    } as Parameters<typeof z.fromJSONSchema>[0]
  ).parse(input) as Record<string, unknown>
}

/**
 * Whether the turn is its author's own account conversation on Smithers
 * Cloud: it belongs to no repository, and host prompt admission marked it
 * private (backend chat/prompt.go). Such a turn has no install API to call.
 */
const accountConversation = (grant: DurableChatGrant): boolean =>
  grant.repositoryId === undefined && grant.request.privateConversation === true

/**
 * A UI-only flow (spec §14.1.4) runs on the author's own screen, never here.
 * Its request shares the committed journal, but only the author's private
 * view projects it. A null field is an absent one. `/theme` names its mode:
 * this host cannot see the screen a toggle would flip.
 *
 * The request is the whole act, so it needs no install API: it carries no
 * payload to a route and spends no credential. An account conversation on
 * Smithers Cloud has no install API at all (compose wires one only for a
 * single-owner install), and withholding these flows there left its agent
 * with `docs` and a how-to for every act a person can take on their own
 * screen — live, asked to list a repository's issues, it answered "I can't
 * list issues right now, but I can show you the documentation". A turn with
 * neither an API nor an author's own screen is offered none of them.
 */
const uiCommand = (row: CatalogDescriptor, command: UiInstruction.UiInstructionCommand): Bind => (grant) =>
  grant.api === undefined && !accountConversation(grant) ? undefined : (args) =>
    Effect.sync(() => {
      const refusal = command === "theme"
        ? "Invalid arguments for theme; use light or dark."
        : `Invalid arguments for ${command}; use its declared payload.`
      let ui: UiInstruction.UiInstructionFrame
      try {
        const payload = Object.entries(commandPayload(row, args)).filter(([, value]) => value !== null)
        ui = UiInstruction.UiInstructionFrameSchema.parse({ ...Object.fromEntries(payload), command })
      } catch {
        return { refusal }
      }
      if (command === "theme" && ui.mode !== "light" && ui.mode !== "dark") return { refusal }
      /*
       * A queued request, and it says so. The committed frame is the whole
       * result this host has: the author's own browser picks the request up
       * from its private view afterwards, and nothing carries back what it
       * then showed or found. Told only "Requested /search.issues on the
       * author's screen", the deployed model read a completed read and
       * answered with an invented issue, its repository, its labels and its
       * reproduction steps (root, account 8 on smithers.sh, 2026-10-14
       * 10:09Z). So the result names the two things that licensed that: the
       * browser runs it, and this host cannot see the screen.
       */
      return {
        cards: [],
        value: `Requested /${command}${command === "theme" ? ` ${ui.mode}` : ""} on the author's screen. `
          + "Their browser runs it; this host cannot see their screen, so never state what it shows or found.",
        ui
      }
    })

/**
 * A flow asked for with its form (THE FORM LAW). The
 * request goes to its author's own screen as an instruction: the form opens
 * there with what the model named as its draft, and the person's Submit runs
 * the flow. Nothing is confirmed or run from here, so every field is
 * optional. Bare argument text is the form's first field; a null or blank
 * field is an absent one.
 */
const formCommand = (row: CatalogDescriptor, command: UiInstruction.FormInstructionCommand): BoundRun => (args) =>
  Effect.sync(() => {
    const text = (args ?? "").trim()
    let ui: UiInstruction.UiInstructionFrame
    try {
      const named: Record<string, unknown> = text.startsWith("{")
        ? JSON.parse(text)
        : { [UiInstruction.FORM_INSTRUCTION_FIELDS[command][0]]: text }
      const draft = Object.entries(named).flatMap(([field, value]): Array<[string, unknown]> => {
        const given = typeof value === "string" ? value.trim() : value
        return given === null || given === "" ? [] : [[field, given]]
      })
      ui = UiInstruction.UiInstructionFrameSchema.parse({ ...Object.fromEntries(draft), command })
    } catch {
      return { refusal: `Invalid arguments for ${command}; use its declared payload.` }
    }
    return {
      cards: [],
      value: `Requested the "${row.summary}" form on the author's screen with the supplied draft. ` +
        "Their browser runs it; this host cannot see their screen or confirm it opened or populated the form. " +
        "Nothing is created until they press Submit; never ask them to type arguments.",
      ui
    }
  })

/** The public text draft fields the catalog form accepts, with no field required. */
const formArgs = (command: UiInstruction.FormInstructionCommand): string =>
  JSON.stringify({
    type: "object",
    properties: Object.fromEntries(
      UiInstruction.FORM_INSTRUCTION_FIELDS[command].map((field) => [field, { type: "string" }])
    ),
    additionalProperties: false
  })

/**
 * `docs` over the bundled pages, as the app runs it: a read hands the model a
 * page's title, summary and Markdown and embeds nothing; otherwise the Docs
 * card embeds the page. Neither reads the repository or calls the API.
 */
const docsCommand: Bind = (_grant, { docs }) => {
  if (docs === undefined || docs.length === 0) return undefined
  return (args, ordinal) =>
    Effect.gen(function*() {
      const input = DocsPages.parseDocsArgs(args)
      if ("error" in input) return { refusal: input.error }
      if (input.payload.mode === "read") {
        const read = DocsPages.readDocsPage(docs, input.payload.page ?? "")
        return "error" in read ? { refusal: read.error } : { cards: [], value: read.value }
      }
      const { card, value } = DocsPages.docsCard(docs, input.payload.page, ordinal, yield* Clock.currentTimeMillis)
      return { cards: [card], value }
    })
}

/**
 * A `confirm` command's answer as the model reads it: its author's pending
 * confirmation. The backend publishes the full Confirm only to its author;
 * shared frames carry the command's status, never its private payload or card.
 */
const confirmed = (answer: ApiAnswer): Outcome => {
  if ("code" in answer) return { refusal: answer.code }
  if (answer.status < 200 || answer.status >= 300) {
    return { refusal: JSON.stringify({ status: answer.status, body: answer.body }) }
  }
  const confirmation = z.object({
    confirmation: z.string().min(1),
    state: z.enum(["pending", "approved", "rejected", "expired"])
  }).safeParse(answer.body)
  if (answer.status === 202 && confirmation.success) return { cards: [], value: JSON.stringify(confirmation.data) }
  return { refusal: "Invalid confirmation response" }
}

/**
 * Flow proposals use the same catalog as the browser. An edit files through
 * `todo.new`, so its author confirms the TODO before it is filed.
 */
const flowCommand = (row: CatalogDescriptor): Bind => (grant, { api }) => {
  const author = grant.api?.author
  if (author === undefined) return undefined
  return (args, ordinal) =>
    Effect.gen(function*() {
      let input: { name?: string | undefined; request?: string | undefined; diff?: string | undefined }
      try {
        const raw = args?.trimStart() ?? ""
        const boundary = raw.search(/\s/)
        const parsed = raw.startsWith("{") ? JSON.parse(raw) : {
          ...(raw === "" ? {} : { name: boundary < 0 ? raw : raw.slice(0, boundary) }),
          ...(boundary < 0 ? {} : { request: raw.slice(boundary).trimStart() })
        }
        input = z.strictObject({
          name: z.string().min(1).optional(),
          request: z.string().min(1).optional(),
          diff: z.string().optional()
        }).parse(parsed)
      } catch {
        return { refusal: `Invalid arguments for ${row.name}; use its declared payload.` }
      }
      const missing = ["name", ...(row.name === "flow.edit" ? ["request"] : [])].filter((key) =>
        input[key as "name" | "request"] === undefined
      )
      if (missing.length > 0) return { refusal: `${row.name} needs ${missing.join(" and ")}` }
      // The required name was checked above; no user code is loaded to resolve it.
      const name = input.name!
      const answer = yield* api("/api/flows", { method: "GET" })
      if ("code" in answer) return { refusal: answer.code }
      const parsed = z.array(FlowCard.FlowCardSchema).safeParse(answer.body)
      if (answer.status !== 200 || !parsed.success) return { refusal: "Flows unavailable" }
      let model = parsed.data.find((flow) => flow.name === name)
      if (model === undefined) {
        const named = yield* api(`/api/flows/${encodeURIComponent(name)}`, { method: "GET" })
        if (!("code" in named) && named.status === 200) {
          const selected = FlowCard.FlowCardSchema.safeParse(named.body)
          if (selected.success && selected.data.name === name) model = selected.data
        }
      }
      if (model === undefined) return { refusal: `No flow ${name}` }
      if (row.name === "flow.edit" && model.system) return { refusal: `${FlowEdit.flowTitle(name)} is built in` }
      const now = yield* Clock.currentTimeMillis
      if (row.name === "flow.edit") {
        const draft = FlowEdit.flowEditTodoInput(model, input.request!, input.diff)
        const request = catalogRequest(catalogDescriptors.find((entry) => entry.name === "todo.new")!, draft)
        return confirmed(yield* api(request.path, { ...request, idempotencyKey: `chat:${grant.turnId}:${ordinal}` }))
      }

      const card: Cards.Card = {
        id: `flow:${name}`,
        kind: "flow",
        title: FlowEdit.flowTitle(name),
        status: "active",
        ordinal,
        createdAt: now,
        payload: { name }
      }
      return { cards: [card], value: JSON.stringify(model) }
    })
}

/** The one descriptor-to-HTTP dispatch path; policy/confirmations stay on the server. */
const catalogCommand = (row: CatalogDescriptor): Bind => (grant, { api }) => {
  if (grant.api === undefined || row.http === null) return undefined
  return (args, ordinal) =>
    Effect.gen(function*() {
      let payload: Record<string, unknown>
      let request: CatalogHttpRequest
      try {
        payload = commandPayload(row, args)
        let binding = row.http!
        // Retry uses github's existing sync door; changing the App remains
        // person-only. No other payload field may select transport authority.
        if (row.name === "github" && payload.operation === "retry") {
          if (Object.keys(payload).some((key) => key !== "operation")) throw new Error("Unavailable payload binding")
          binding = { ...binding, method: "POST", body: {} }
        }
        const projection = binding.method === "GET" ? binding.query : binding.body
        if (binding.method === "GET" && projection !== undefined) {
          const fields = new Set([
            ...Object.values(projection),
            ...[...binding.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!)
          ])
          if (Object.keys(payload).some((key) => !fields.has(key))) throw new Error("Unavailable payload binding")
        }
        request = catalogRequest({ http: binding }, payload)
      } catch {
        return { refusal: `Invalid arguments for ${row.name}; use its declared payload.` }
      }
      // A call's position is stable within the durable turn. The model cannot
      // choose or replace this key, even when it supplies one in its payload.
      const answer = yield* api(request.path, {
        ...request,
        idempotencyKey: `chat:${grant.turnId}:${ordinal}`
      })
      if (row.agent === "confirm") return confirmed(answer)
      if ("code" in answer) return { refusal: answer.code }
      if (answer.status < 200 || answer.status >= 300) {
        return { refusal: JSON.stringify({ status: answer.status, body: answer.body }) }
      }
      const now = yield* Clock.currentTimeMillis
      if (row.name === "stack") {
        const parsed = HomeCard.HomeCardSchema.safeParse(answer.body)
        if (!parsed.success) return { refusal: "Invalid stack response" }
        const cards: Array<Cards.Card> = []
        const todo = catalogDescriptors.find((entry) => entry.name === "todo")!
        for (const item of parsed.data.items) {
          if (item.state === "merged" || item.state === "dropped") continue
          const request = catalogRequest(todo, { n: item.n })
          const detail = yield* api(request.path, request)
          if ("code" in detail) return { refusal: detail.code }
          const model = TodoCard.TodoCardSchema.safeParse(detail.body)
          if (detail.status !== 200 || !model.success || model.data.n !== item.n) {
            return { refusal: "Invalid TODO response" }
          }
          cards.push(TodoCommands.todoCard(item.n, model.data, ordinal, now))
        }
        return { cards, value: JSON.stringify(parsed.data) }
      }
      if (row.name === "todo") {
        const parsed = TodoCard.TodoCardSchema.safeParse(answer.body)
        if (!parsed.success) return { refusal: "Invalid TODO response" }
        return {
          cards: [TodoCommands.todoCard(parsed.data.n, parsed.data, ordinal, now)],
          value: JSON.stringify(parsed.data)
        }
      }
      return { cards: [], value: JSON.stringify({ status: answer.status, body: answer.body }) }
    })
}

/** A command this turn's grant runs. */
interface Offered {
  readonly command: AgentCommands.AgentCommand & { readonly args: string }
  readonly run: BoundRun
  /** Asked for with its form on the author's screen, never run from here. */
  readonly asked?: true
}

/** The commands this turn's grant runs, in the order the list and the instructions name them. */
const offeredCommands = (grant: DurableChatGrant, transport: HostTransport): ReadonlyArray<Offered> =>
  catalogDescriptors.flatMap((row): ReadonlyArray<Offered> => {
    if (
      !row.actors.includes("app_agent") || row.visibility === "hidden" ||
      (row.agent !== "run" && row.agent !== "confirm")
    ) return []
    if (UiInstruction.isFormInstructionCommand(row.name) && accountConversation(grant)) {
      const command: Offered["command"] = {
        name: row.name,
        summary: row.summary,
        agent: row.agent,
        args: formArgs(row.name)
      }
      return [{ command, run: formCommand(row, row.name), asked: true }]
    }
    const bind = row.name === "files" ?
      filesList
      : row.name === "file" ?
      filesRead
      : row.name === "flow" || row.name === "flow.edit" ?
      flowCommand(row)
      : UiInstruction.isUiInstructionCommand(row.name) ?
      uiCommand(row, row.name)
      : row.name === "docs" ?
      docsCommand
      : catalogCommand(row)
    const run = bind(grant, transport)
    const command: Offered["command"] = {
      name: row.name,
      summary: row.summary,
      agent: row.agent,
      args: row.name === "files" ? FileList.FILES_LIST_COMMAND.args : row.name === "file"
        ? FileRead.FILES_READ_COMMAND.args
        : JSON.stringify({ ...row.payload.schema, $defs: row.payload.definitions, additionalProperties: false })
    }
    return run === undefined ? [] : [{ command, run }]
  })

/**
 * How a turn answers "how does it work": from the page that covers it, which
 * it names. A page never stands in for a command: a turn that relays a page's
 * steps for an act a command carries out has handed the work back (#3823).
 */
const docsReadLine = (docs: ReadonlyArray<DocsPages.DocsPage>): string =>
  `Asked how something in Smithers works, or to be shown its documentation, run docs with {"mode":"read","page":"<page>"} for the page that covers it (pages: ${
    docs.map((page) => page.slug).join(", ")
  }), answer from what it returns, and name the page you read. docs never answers a request a command above carries out: run that command instead of relaying a page's steps.`

/**
 * How a turn that asks for a new flow with its form answers a request for
 * one. Asked "can we create a workflow", a live model answered with steps and
 * a source template for the person to write (#3823).
 */
const FLOW_NEW_LINE =
  "Asked to create, make, build or automate a flow or workflow (\"can we …\" included), run flow.new in that turn: pass what the flow should do as description when the person said it, and nothing when they did not. Then tell them in one sentence that the form was requested; never claim it opened or populated without a browser completion receipt. Never explain how to write a flow by hand unless they ask for exactly that."

/** How a turn that can list finds a file it was not named: it lists, never guesses. */
const LIST_BEFORE_READ_LINE =
  "Asked about the repository's code without a file named, run files with no argument to list the root, then list or read the paths it shows; never guess a path."

/**
 * The instructions of a turn this host runs commands for. They replace the
 * request's own, which describe its client's commands: the model reads the
 * app agent's standing rules and exactly the commands this host runs for the
 * turn's author, and no other.
 */
const hostInstructions = (offered: ReadonlyArray<Offered>, docs: ReadonlyArray<DocsPages.DocsPage>): string => {
  const reads = offered.flatMap(({ command }) =>
    command.name === FileList.FILES_LIST_COMMAND.name || command.name === FileRead.FILES_READ_COMMAND.name
      ? [command.name]
      : []
  )
  /*
   * A turn with no bundled pages is offered no `docs` at all, so the rule that
   * hands Smithers' own subject to the documentation command is stated only
   * here, beside the command itself: told to read a page it cannot read and
   * "never from memory", such a turn has only a refusal left (#3881).
   */
  const documentation = offered.some(({ command }) => command.name === "docs")
  return [
    AgentInstructions.AGENT_NAME_LINE,
    "You have one tool, \"commands\": action \"list\" returns the commands below; action \"execute\" runs one by name with its argument text, as the person who asked.",
    AgentInstructions.TOOL_CHANNEL_LINE,
    AgentInstructions.ASK_IS_PERMISSION_LINE,
    AgentInstructions.ASSISTANT_ACTS_LINE,
    AgentInstructions.CONVERSATION_IS_NOT_A_COMMAND_LINE,
    AgentInstructions.smithersSubjectLine(documentation),
    AgentInstructions.ANNOUNCED_ACT_LINE,
    AgentInstructions.RUN_IS_NOT_RESULT_LINE,
    AgentInstructions.FAILED_RESULT_LINE,
    AgentInstructions.ACCOUNT_NUMBERS_LINE,
    "",
    "The commands you can run in this conversation, and no others (any other answers \"unknown-command\" and nothing runs):",
    ...offered.map(({ command: { args, ...command } }) =>
      AgentInstructions.agentCommandLine({
        ...command,
        ...(command.name === "todo" ?
          { args: "<Tn>" }
          : command.name === "todo.new" ?
          { args: "[text]" }
          : (command.name === "file" || command.name === "files") && args !== undefined ?
          { args }
          : {})
      })
    ),
    "Call commands with action list to inspect payload schemas. HTTP commands accept a JSON object; TODO references also accept Tn.",
    ...(reads.includes(FileList.FILES_LIST_COMMAND.name) ? [LIST_BEFORE_READ_LINE] : []),
    ...(offered.some(({ command, asked }) => asked === true && command.name === "flow.new") ? [FLOW_NEW_LINE] : []),
    ...(offered.some(({ command, asked }) => asked === true && command.name === "change.ask")
      ? [
        "Asked to add, fix, implement, change, remove, refactor or test repository code, run change.ask with the person’s request in that turn. It only shows the confirmation form; the person presses Start agent before any coding run starts. Never start a coding session yourself or claim the change has started before the person confirms."
      ]
      : []),
    ...(documentation ? [docsReadLine(docs)] : []),
    "",
    `Everything this list lacks is an ACT you cannot take yet; it is never a subject you cannot discuss. ${
      AgentInstructions.cantYetsSentence(AgentInstructions.namedCantYets(reads))
    }`,
    ...AgentInstructions.WORKFLOW_LAUNDERING_RULE
  ].join("\n")
}

/**
 * The runtime context of a turn this host runs commands for: the client's
 * facts, with this host's capability lines in place of the client's, and
 * without the client's blocks that name commands only the client runs (the
 * tutorial, the Cloud session and the repository check).
 */
const hostContext = (context: AgentContext.AgentRuntimeContext): AgentContext.AgentRuntimeContext => {
  const { cloud: _cloud, onboarding: _onboarding, repositoryUpdate: _repositoryUpdate, ...facts } = context
  return {
    ...facts,
    capabilities: [
      "Hold a streaming conversation in this chat and read its visible transcript.",
      "Run the commands the instructions list through the \"commands\" tool, as the person who asked; read the returned status before claiming success. Pending confirmations require the person to act."
    ],
    limitations: [
      "Cannot see or control the host environment beyond what this context block states.",
      "Runs no command the instructions do not list: any other answers unknown-command, and nothing runs."
    ]
  }
}

/** The request of a turn this host runs commands for: its instructions, context and tool are this host's. */
const hostRequest = (
  request: NativeAgent.StartAgentTurnRequest,
  offered: ReadonlyArray<Offered>,
  docs: ReadonlyArray<DocsPages.DocsPage>
): NativeAgent.StartAgentTurnRequest => {
  const { context, ...rest } = request
  return {
    ...rest,
    instructions: hostInstructions(offered, docs),
    ...(context === undefined ? {} : { context: hostContext(context) }),
    tools: [AgentCommands.commandsToolSpec]
  }
}

/**
 * Runs one command and returns what the model reads. The journal records the
 * call and its cards, or its refusal; a refusal ends the call, never the
 * turn, so the model can say what happened.
 */
const runCommand = <E>(
  grant: DurableChatGrant,
  offered: Offered,
  args: string | undefined,
  link: number,
  ordinal: number,
  write: FrameWriter<E>
): Effect.Effect<string, E> =>
  Effect.gen(function*() {
    const runId = grant.request.runId
    const name = offered.command.name
    yield* write({
      runId,
      type: "call.started",
      link,
      ordinal,
      name,
      description: offered.command.summary,
      ...(args === undefined ? {} : { arguments: args })
    })
    const outcome = yield* offered.run(args, ordinal)
    if ("refusal" in outcome) {
      yield* write({ runId, type: "gate.rejected", link, kind: "call_failed", message: outcome.refusal })
      return `failed: ${outcome.refusal}`
    }
    for (const card of outcome.cards) yield* write({ runId, type: "card", card })
    yield* write({
      runId,
      type: "call.settled",
      link,
      ordinal,
      name,
      verdict: "run",
      ...(outcome.ui ? { ui: outcome.ui } : {})
    })
    return AgentToolResult.boundToolResult(outcome.value).modelOutput
  })

/**
 * Runs one held tool call on the host and returns what the model reads: the
 * commands tool's list of what this turn runs, or one command's result.
 */
const runHostTool = <E>(
  grant: DurableChatGrant,
  offered: ReadonlyArray<Offered>,
  call: HeldToolCall,
  link: number,
  ordinal: number,
  write: FrameWriter<E>
): Effect.Effect<string, E> => {
  // A turn offered no tool runs none, whatever the model calls.
  if (call.name !== AgentCommands.commandsToolSpec.name || offered.length === 0) {
    return Effect.succeed(AgentCommands.unknownToolResult(call.name))
  }
  const decoded = AgentCommands.decodeCommandsCall(call.arguments)
  if ("failure" in decoded) return Effect.succeed(decoded.failure)
  if (decoded.action === "list") {
    const listed = offered.flatMap(({ command }) =>
      decoded.namespace === "" || command.name === decoded.namespace ||
        command.name.startsWith(`${decoded.namespace}.`)
        ? [{
          name: command.name,
          summary: command.summary,
          args: command.args
        }]
        : []
    )
    return Effect.succeed(JSON.stringify({ commands: listed }))
  }
  const target = offered.find(({ command }) => command.name === decoded.name)
  if (target === undefined) return Effect.succeed(AgentCommands.unknownCommandResult(decoded.name))
  return runCommand(grant, target, decoded.args, link, ordinal, write)
}

/**
 * Runs a host-owned turn: each model leg that ends in tool calls has them run
 * on the host, in order, and continues with their results. The last leg's
 * terminal frame states the whole turn's token counts; a turn still calling
 * tools after `MAX_TOOL_LEGS` legs ends with `tool_limit`.
 *
 * @category runners
 * @since 1.0.0-rc.0
 */
export const runHostTurn = <E>(
  model: Model.Model,
  grant: DurableChatGrant,
  options: ModelTurnOptions,
  write: FrameWriter<E>,
  transport: HostTransport,
  diagnostics?: HostDiagnostics
): Effect.Effect<void, Model.ModelFailure | ModelError.ModelError | E, ModelStep.Requirements> =>
  Effect.gen(function*() {
    const offered = offeredCommands(grant, transport)
    /*
     * What this turn could do, as counts and flags. A turn that answers "I
     * can't" because its grant carried no API, no source or no pages reads in
     * the journal exactly like a model that chose not to act; this record
     * separates the two without naming a command, a payload or a credential.
     */
    diagnostics?.record("host_tools", "offered", {
      commands: offered.length,
      api: grant.api !== undefined,
      source: grant.source !== undefined,
      docs: (transport.docs ?? []).length,
      account: accountConversation(grant)
    })
    // A turn offered no command keeps its request's own instructions and context: this host owns neither.
    let request: NativeAgent.StartAgentTurnRequest = offered.length === 0
      ? { ...grant.request, tools: [] }
      : hostRequest(grant.request, offered, transport.docs ?? [])
    if (grant.agentInstructions !== undefined) {
      request = { ...request, instructions: request.instructions + "\n\n" + grant.agentInstructions }
    }
    /*
     * WHICH prompt this turn read, as shape only.
     *
     * A turn that answers "I can't do that yet" reads in the journal exactly
     * like a provider stall or a model that had nothing to say, and the
     * instructions it actually read are the one thing no frame carries. Two
     * live account turns refused a plain ten-section explanation of message
     * queues (2026-10-14 10:36Z and 10:37Z) and the only way to tell which
     * prompt revision they read was to guess from the deploy. These are
     * lengths, counts, flags and a prompt DIGEST — never a line of the prompt,
     * never a credential, and never a word the person wrote.
     */
    const instructions = utf8.encode(request.instructions)
    diagnostics?.record("host_tools", "prompt", {
      replaced: offered.length > 0,
      // Bytes as the wire and the digest count them: the prompt's dashes and
      // ellipses are multi-byte, so a code-unit count would not match either.
      instructionBytes: instructions.byteLength,
      instructionLines: request.instructions.split("\n").length,
      instructionSha: digestSync(instructions).slice(0, 12),
      appended: grant.agentInstructions !== undefined,
      appendedBytes: grant.agentInstructions === undefined ? 0 : utf8.encode(grant.agentInstructions).byteLength,
      context: request.context !== undefined,
      contextVersion: request.context?.version ?? 0,
      capabilities: request.context?.capabilities.length ?? 0,
      limitations: request.context?.limitations.length ?? 0,
      messages: request.messages.length
    })
    let usage: NativeAgent.AgentTurnUsage | undefined
    let ordinal = 0
    for (let link = 0;; link += 1) {
      const held = yield* runModelTurn(model, request, options, write, { usage }, diagnostics)
      if (held === undefined) return
      usage = held.usage
      // The last leg's calls would have no leg left to read their results.
      if (link + 1 === AgentToolResult.MAX_TOOL_LEGS) break
      const results: Array<NativeAgent.AgentChatMessage> = []
      for (const call of held.calls) {
        const output = yield* runHostTool(grant, offered, call, link, ordinal, write)
        ordinal += 1
        results.push(
          { type: "function_call", call_id: call.id, name: call.name, arguments: call.arguments },
          { type: "function_call_output", call_id: call.id, output }
        )
      }
      request = { ...request, messages: [...request.messages, ...results] }
    }
    yield* write({
      runId: grant.request.runId,
      type: "done",
      reason: "tool_limit",
      ...(usage === undefined ? {} : { usage })
    })
  })
