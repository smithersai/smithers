/**
 * A client of the Agent Client Protocol (ACP): JSON-RPC 2.0 between a client
 * and an agent, one message per line on the agent's stdio
 * (https://agentclientprotocol.com).
 *
 * {@link make} speaks to one agent over a {@link Transport}, two plain values
 * a host builds from a child process's stdout and stdin, so this module names
 * no platform. It covers what a runner needs to drive any ACP agent through
 * one task: `initialize`, `session/new` or `session/load`, `session/prompt`
 * and its stop reason, `session/cancel`, the `_session/steering` extension
 * for a message in the middle of a turn, and every `session/update` the agent
 * streams, passed on as it arrived. The client offers the agent no file
 * system and no terminal, so the agent works with its own tools, and it
 * answers a permission request with the agent's first option of the kind its
 * `permission` policy picks.
 *
 * Errors carry codes only: an agent's error message can quote its task.
 *
 * @since 1.0.0
 */

import { Fault } from "@smthrs/flow"
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as ModelPolicy from "./ModelPolicy.vibe"

/**
 * The protocol version this client speaks.
 *
 * @category constants
 * @since 1.0.0
 */
export const PROTOCOL_VERSION = 1

/**
 * Why a prompt turn ended, as the agent said.
 *
 * @category constants
 * @since 1.0.0
 */
export const STOP_REASONS = ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"] as const

/**
 * Why a prompt turn ended, decoded.
 *
 * @category models
 * @since 1.0.0
 */
export type StopReason = (typeof STOP_REASONS)[number]

/**
 * The conversation with the agent failed: `closed` (its output ended or could
 * not be written), `protocol` (it sent what the protocol doesn't allow), or
 * `remote` (it answered a request with an error, whose JSON-RPC code is
 * `rpcCode`). The agent's own message is never kept.
 *
 * @category errors
 * @since 1.0.0
 */
export class AcpError extends Schema.TaggedError<AcpError>()("@smthrs/agent/Acp/AcpError", {
  code: Schema.Literals(["closed", "protocol", "remote"]),
  method: Schema.String,
  rpcCode: Schema.optional(Schema.Int)
}) {}

Fault.register("@smthrs/agent/Acp/AcpError", "infra")

/**
 * The two ends of an agent's stdio: the lines it writes, and how to write one
 * line to it (without its newline).
 *
 * @category models
 * @since 1.0.0
 */
export interface Transport<E = never, R = never> {
  readonly incoming: Stream.Stream<string, E, R>
  readonly send: (line: string) => Effect.Effect<void, unknown>
}

/**
 * One `session/update` as the agent sent it: its session, its kind (the
 * `sessionUpdate` discriminator, such as `agent_message_chunk`, `tool_call`
 * or `usage_update`), and the whole update object.
 *
 * @category models
 * @since 1.0.0
 */
export interface Update {
  readonly sessionId: string
  readonly kind: string
  readonly update: Readonly<Record<string, unknown>>
}

/**
 * What the agent said of itself at `initialize`: the version it agreed to,
 * whether it can load a session it ran before, and whether it takes a message
 * in the middle of a turn (`_session/steering`, which it advertises as
 * `_meta.steering.supported`).
 *
 * @category models
 * @since 1.0.0
 */
export interface Initialized {
  readonly protocolVersion: number
  readonly loadSession: boolean
  readonly steering: boolean
}

/**
 * The client of one agent.
 *
 * @category models
 * @since 1.0.0
 */
export interface Client {
  readonly initialize: Effect.Effect<Initialized, AcpError>
  readonly newSession: (cwd: string) => Effect.Effect<string, AcpError>
  readonly loadSession: (sessionId: string, cwd: string) => Effect.Effect<void, AcpError>
  /** Sends `text` as one prompt turn and answers its stop reason once the turn ends. */
  readonly prompt: (sessionId: string, text: string) => Effect.Effect<StopReason, AcpError>
  /** Asks the agent to end the session's turn; its prompt then answers `cancelled`. */
  readonly cancel: (sessionId: string) => Effect.Effect<void, AcpError>
  /**
   * Hands `text` to the session's turn in flight (`_session/steering`, an
   * extension the published ACP adapters of two coding agents serve): whether the
   * agent took it in. Ask it only of an agent whose `initialize` said
   * `steering`. Taken in is not read: the agent's next update is the first
   * sign it read the message.
   */
  readonly steer: (sessionId: string, text: string) => Effect.Effect<boolean, AcpError>
  /** Selects `modelId` on `sessionId` via `session/set_model`. */
  readonly setModel: (sessionId: string, modelId: string) => Effect.Effect<void, AcpError>
  /** Returns the current model reported for `sessionId`, if any. */
  readonly currentModel: (sessionId: string) => Effect.Effect<Option.Option<string>>
  /** Enforces `policy` on `sessionId` (selecting `policy.model` when needed) before any prompt turn. */
  readonly enforceModelPolicy: (
    sessionId: string,
    policy: ModelPolicy.ModelPolicy
  ) => Effect.Effect<string, AcpError | ModelPolicy.ModelPolicyRefused>
}

/**
 * How the client answers the agent's permission requests: `allow` picks the
 * first `allow_once` option, or the first `allow_always` option when the
 * request offers no `allow_once`; `reject` the first `reject_once` or
 * `reject_always` option. A request with no such option is answered
 * `cancelled`.
 *
 * A grant for the rest of the session (`allow_always`) is given only to a
 * caller that set `allow` itself: with {@link Options.permission} left unset
 * the client grants single requests (`allow_once`) and answers a request that
 * offers only `allow_always` `cancelled`.
 *
 * @category models
 * @since 1.0.0
 */
export type Permission = "allow" | "reject"

/**
 * How {@link make} is set up.
 *
 * @category models
 * @since 1.0.0
 */
export interface Options {
  /**
   * Runs for each `session/update` in order. A failure is logged by kind and dropped.
   * The client reads the next line only after this handler returns. Fork requests
   * such as `steer` with `Effect.forkChild` and observe their results outside the
   * handler. Awaiting the reply here would block the reader that delivers it.
   */
  readonly onUpdate: (update: Update) => Effect.Effect<void>
  /**
   * Unset, the client grants one request at a time: it picks `allow_once` and
   * never `allow_always`. Every answer is logged by the kind chosen.
   */
  readonly permission?: Permission | undefined
  /** The client's name and version, as `initialize` sends them. */
  readonly clientInfo?: { readonly name: string; readonly version: string } | undefined
}

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
const Message = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.Int, Schema.String])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Unknown),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Struct({ code: Schema.Int }))
})
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message))
// A peer can send its own request with the same id. Only a line without a method can answer ours.
const decodeReplyId = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({
  id: Schema.Int,
  method: Schema.optionalKey(Schema.Never)
})))
const SessionUpdate = Schema.Struct({
  sessionId: Schema.String,
  update: Schema.Struct({ sessionUpdate: Schema.String })
})
const decodeUpdate = Schema.decodeUnknownOption(SessionUpdate)
const isObject = Schema.is(JsonObject)
const InitializeResult = Schema.Struct({
  protocolVersion: Schema.Int,
  agentCapabilities: Schema.optional(Schema.Struct({ loadSession: Schema.optional(Schema.Boolean) })),
  _meta: Schema.optional(Schema.NullOr(Schema.Struct({
    steering: Schema.optional(Schema.Struct({ supported: Schema.optional(Schema.Boolean) }))
  })))
})
const SteeringResult = Schema.Struct({ outcome: Schema.String })
const SessionModels = Schema.Struct({
  currentModelId: Schema.optional(Schema.String),
  availableModels: Schema.optional(Schema.Array(Schema.Struct({
    modelId: Schema.String,
    name: Schema.optional(Schema.String)
  })))
})
const NewSessionResult = Schema.Struct({
  sessionId: Schema.String,
  models: Schema.optional(Schema.NullOr(SessionModels))
})
const LoadSessionResult = Schema.Struct({
  models: Schema.optional(Schema.NullOr(SessionModels))
})
const PromptResult = Schema.Struct({ stopReason: Schema.Literals(STOP_REASONS) })
const PermissionRequest = Schema.Struct({
  options: Schema.Array(Schema.Struct({ optionId: Schema.String, kind: Schema.String }))
})
const decodePermission = Schema.decodeUnknownOption(PermissionRequest)

type Pending = Deferred.Deferred<unknown, AcpError>

/**
 * The option a permission request is answered with, by policy: the first of the policy's kinds, in order. A
 * single grant comes before a session-wide one, and an unset policy never grants session-wide.
 */
const chosen = (
  request: unknown,
  permission: Permission | undefined
): Option.Option<{ readonly optionId: string; readonly kind: string }> =>
  Option.flatMap(decodePermission(request), ({ options }) => {
    const kinds = permission === "reject"
      ? ["reject_once", "reject_always"]
      : permission === "allow"
      ? ["allow_once", "allow_always"]
      : ["allow_once"]
    for (const kind of kinds) {
      const option = options.find((each) => each.kind === kind)
      if (option !== undefined) return Option.some({ optionId: option.optionId, kind })
    }
    return Option.none()
  })

/**
 * Starts a client of the agent at the other end of `transport`, reading its
 * lines on a fiber in the current scope. Requests in flight when the agent's
 * output ends fail `closed`.
 *
 * @example
 * ```ts
 * import { Acp } from "@smthrs/agent"
 * import * as Effect from "effect/Effect"
 * import * as Stream from "effect/Stream"
 *
 * const session = (transport: Acp.Transport, cwd: string) =>
 *   Effect.gen(function*() {
 *     const client = yield* Acp.make(transport, { onUpdate: (update) => Effect.log(update.kind) })
 *     yield* client.initialize
 *     const id = yield* client.newSession(cwd)
 *     return yield* client.prompt(id, "Add a README")
 *   }).pipe(Effect.scoped)
 * ```
 *
 * @category constructors
 * @since 1.0.0
 */
export const make = <E, R>(
  transport: Transport<E, R>,
  options: Options
): Effect.Effect<Client, never, R | Scope.Scope> =>
  Effect.gen(function*() {
    const permission = options.permission
    const pending = new Map<number, { readonly method: string; readonly deferred: Pending }>()
    const takePending = (id: number | string | undefined) => {
      if (typeof id !== "number") return
      const entry = pending.get(id)
      pending.delete(id)
      return entry
    }
    const nextId = yield* Ref.make(0)
    const closed = yield* Ref.make(false)
    const sessionModels = new Map<string, string>()
    const write = (method: string, value: unknown) =>
      transport.send(JSON.stringify(value)).pipe(Effect.mapError(() => new AcpError({ code: "closed", method })))
    const answer = (id: number | string, method: string, result: unknown) =>
      write(method, { jsonrpc: "2.0", id, result }).pipe(Effect.ignore)
    const refuse = (id: number | string, method: string, code: number) =>
      write(method, { jsonrpc: "2.0", id, error: { code, message: "Not supported by this client" } }).pipe(
        Effect.ignore
      )
    // Suspended: the requests to settle are the ones pending when the input ends, not when this is built.
    const settleAll = (error: (method: string) => AcpError) =>
      Effect.suspend(() =>
        Effect.forEach([...pending.values()], ({ deferred, method }) => Deferred.fail(deferred, error(method)), {
          discard: true
        })
      ).pipe(Effect.ensuring(Effect.sync(() => pending.clear())))
    const onLine = (line: string): Effect.Effect<void> =>
      Effect.gen(function*() {
        if (line.trim() === "") return
        const decoded = decodeMessage(line)
        if (Option.isNone(decoded)) {
          yield* Effect.logWarning("acp.message").pipe(Effect.annotateLogs({ outcome: "undecodable" }))
          const reply = decodeReplyId(line)
          if (Option.isNone(reply)) return
          const entry = takePending(reply.value.id)
          if (entry !== undefined) {
            yield* Deferred.fail(entry.deferred, new AcpError({ code: "protocol", method: entry.method }))
          }
          return
        }
        const message = decoded.value
        if (message.method === undefined) {
          // A response: settle the request it answers. An id this client never sent is dropped.
          const entry = takePending(message.id)
          if (entry === undefined) return
          if (message.error !== undefined) {
            yield* Deferred.fail(
              entry.deferred,
              new AcpError({ code: "remote", method: entry.method, rpcCode: message.error.code })
            )
          } else {
            yield* Deferred.succeed(entry.deferred, message.result ?? null)
          }
          return
        }
        if (message.id === undefined) {
          if (message.method !== "session/update") return
          const update = decodeUpdate(message.params)
          if (Option.isNone(update) || !isObject((message.params as { update: unknown }).update)) {
            yield* Effect.logWarning("acp.update").pipe(Effect.annotateLogs({ outcome: "undecodable" }))
            return
          }
          const raw = (message.params as { update: Record<string, unknown> }).update
          const kind = update.value.update.sessionUpdate
          yield* options.onUpdate({ sessionId: update.value.sessionId, kind, update: raw }).pipe(
            // A handler's failure is dropped and logged by kind, never its cause, which can quote the update. The
            // fiber's own interruption never reaches here; an interrupt inside the handler is logged as such.
            Effect.catchCause((cause) =>
              Effect.logWarning("acp.update").pipe(
                Effect.annotateLogs({ outcome: "handler_failed", kind, interrupted: Cause.hasInterruptsOnly(cause) })
              )
            )
          )
          return
        }
        // A request from the agent. Only a permission request is served; the client offered no file system or
        // terminal, so any other method is not found.
        if (message.method === "session/request_permission") {
          const option = chosen(message.params, permission)
          // Logged by policy and kind only: a request's title and input can quote the user's work.
          yield* Effect.logInfo("acp.permission").pipe(
            Effect.annotateLogs({
              policy: permission ?? "allow_once",
              outcome: Option.isSome(option) ? option.value.kind : "cancelled"
            })
          )
          yield* answer(
            message.id,
            message.method,
            Option.isSome(option)
              ? { outcome: { outcome: "selected", optionId: option.value.optionId } }
              : { outcome: { outcome: "cancelled" } }
          )
          return
        }
        yield* refuse(message.id, message.method, -32601)
      })
    yield* Stream.runForEach(transport.incoming, onLine).pipe(
      // The agent's output ending, however it ended, closes the client: every request in flight fails `closed`.
      Effect.catchCause((cause) =>
        Effect.logDebug("acp.output").pipe(
          Effect.annotateLogs({ outcome: "failed", interrupted: Cause.hasInterruptsOnly(cause) })
        )
      ),
      Effect.ensuring(
        Ref.set(closed, true).pipe(Effect.andThen(settleAll((method) => new AcpError({ code: "closed", method }))))
      ),
      Effect.forkScoped
    )
    const request = (method: string, params: unknown): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function*() {
        if (yield* Ref.get(closed)) return yield* new AcpError({ code: "closed", method })
        const id = yield* Ref.getAndUpdate(nextId, (n) => n + 1)
        const deferred = yield* Deferred.make<unknown, AcpError>()
        pending.set(id, { method, deferred })
        yield* write(method, { jsonrpc: "2.0", id, method, params }).pipe(
          Effect.tapError(() => Effect.sync(() => pending.delete(id)))
        )
        return yield* Deferred.await(deferred)
      })
    const decoded = <A>(method: string, schema: Schema.Decoder<A>) => (value: unknown) =>
      Schema.decodeUnknownEffect(schema)(value).pipe(
        Effect.mapError(() => new AcpError({ code: "protocol", method }))
      )
    const client: Client = {
      initialize: request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        ...(options.clientInfo === undefined ? {} : { clientInfo: options.clientInfo })
      }).pipe(
        Effect.flatMap(decoded("initialize", InitializeResult)),
        Effect.map((result) => ({
          protocolVersion: result.protocolVersion,
          loadSession: result.agentCapabilities?.loadSession === true,
          steering: result._meta?.steering?.supported === true
        }))
      ),
      newSession: (cwd) =>
        request("session/new", { cwd, mcpServers: [] }).pipe(
          Effect.flatMap(decoded("session/new", NewSessionResult)),
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result.models?.currentModelId !== undefined) {
                sessionModels.set(result.sessionId, result.models.currentModelId)
              }
            })
          ),
          Effect.map((result) => result.sessionId)
        ),
      loadSession: (sessionId, cwd) =>
        request("session/load", { sessionId, cwd, mcpServers: [] }).pipe(
          Effect.tap((raw) =>
            Effect.sync(() => {
              const parsed = Schema.decodeUnknownOption(LoadSessionResult)(raw)
              if (Option.isSome(parsed) && parsed.value.models?.currentModelId !== undefined) {
                sessionModels.set(sessionId, parsed.value.models.currentModelId)
              }
            })
          ),
          Effect.asVoid
        ),
      prompt: (sessionId, text) =>
        request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }).pipe(
          Effect.flatMap(decoded("session/prompt", PromptResult)),
          Effect.map((result) => result.stopReason)
        ),
      cancel: (sessionId) =>
        write("session/cancel", { jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }),
      steer: (sessionId, text) =>
        request("_session/steering", { sessionId, prompt: [{ type: "text", text }] }).pipe(
          Effect.flatMap(decoded("_session/steering", SteeringResult)),
          Effect.map((result) => result.outcome === "injected")
        ),
      setModel: (sessionId, modelId) =>
        request("session/set_model", { sessionId, modelId }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              sessionModels.set(sessionId, modelId)
            })
          ),
          Effect.asVoid
        ),
      currentModel: (sessionId) => Effect.sync(() => Option.fromNullishOr(sessionModels.get(sessionId))),
      enforceModelPolicy: (sessionId, policy) =>
        Effect.gen(function*() {
          const observed = sessionModels.get(sessionId)
          if (policy.model !== undefined && observed !== policy.model) {
            // Check requested model against prefix allow/deny rules before switching.
            yield* ModelPolicy.checkModel(policy, policy.model)
            yield* client.setModel(sessionId, policy.model)
          }
          const effective = sessionModels.get(sessionId) ?? policy.model
          return yield* ModelPolicy.checkModel(policy, effective)
        })
    }
    return client
  })

/**
 * The text of an `agent_message_chunk` update whose content is text, else
 * none.
 *
 * @category getters
 * @since 1.0.0
 */
export const messageText = (update: Update): Option.Option<string> => {
  if (update.kind !== "agent_message_chunk") return Option.none()
  const content = update.update.content
  return isObject(content) && content.type === "text" && typeof content.text === "string"
    ? Option.some(content.text)
    : Option.none()
}

/**
 * What a `usage_update` says: the tokens in context, and the session's
 * cumulative cost in US dollars when the agent reports it in USD.
 *
 * @category getters
 * @since 1.0.0
 */
export const usage = (
  update: Update
): Option.Option<{ readonly contextTokens: number; readonly costUsd: number | undefined }> => {
  if (update.kind !== "usage_update" || typeof update.update.used !== "number") return Option.none()
  const cost = update.update.cost
  const costUsd = isObject(cost) && cost.currency === "USD" && typeof cost.amount === "number" ? cost.amount : undefined
  return Option.some({ contextTokens: update.update.used, costUsd })
}
