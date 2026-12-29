/**
 * The seats the model picker offers: only providers this machine can reach.
 *
 * A seat is `provider:modelId`, resolved by the Smithers native seat resolver.
 * Detection is `smithers`' own (`@smthrs/cli/Providers`): a codex login makes
 * `openai:*` seats run on the ChatGPT subscription, a Claude subscription
 * signed in to Claude Code adds `claude-code:*` seats when no Anthropic key is
 * set, and a provider key makes that provider's seats available. Account pools
 * offer their shared default only after connected, permitted routes are read.
 */
import * as SeatRouter from "@smthrs/agent/SeatRouter"
import * as NodeControl from "@smthrs/cli/NodeControl"
import * as Providers from "@smthrs/cli/Providers"
import * as GrantStore from "@smthrs/kernel/GrantStore"
import * as KernelHttpClient from "@smthrs/kernel/HttpClient"
import * as Auth from "@smthrs/model/Auth"
import * as Endpoint from "@smthrs/model/Endpoint"
import { ModelError } from "@smthrs/model/ModelError"
import * as RequestExecutor from "@smthrs/model/RequestExecutor"
import { Effect, Layer, Redacted } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import type { Tab } from "./workspace.ts"

export interface Model {
  readonly seat: string
  readonly label: string
  readonly provider: string
  /** The model proxy signs for this ChatGPT seat, so it proves no Codex login on this machine. */
  readonly proxied?: boolean
}

export const delegateModels = {
  cerebras: Providers.defaultSeat.cerebras,
  luna: Providers.seatAliases.luna!,
  sol: Providers.seatAliases.sol!
} as const
export type DelegateModel = string

/** A seat with the display label the seat catalog in `Providers` gives it. */
const described = (seat: string): Omit<Model, "provider"> => ({
  seat,
  label: Providers.describeSeat(seat)?.label ?? seat
})

const subscription: ReadonlyArray<Omit<Model, "provider">> = [described(Providers.seatAliases.sol!)]

const byProvider: Readonly<Record<Providers.Candidate, ReadonlyArray<Omit<Model, "provider">>>> = {
  "codex-subscription": subscription,
  openai: subscription,
  "kimi-k3": [described(Providers.defaultSeat["kimi-k3"])],
  gemini: [described(Providers.defaultSeat.gemini)],
  openrouter: [described(Providers.defaultSeat.openrouter)],
  cerebras: [described(Providers.defaultSeat.cerebras)]
}

const anthropic: ReadonlyArray<Omit<Model, "provider">> = [
  described(Providers.seatAliases.opus!),
  described(Providers.seatAliases.sonnet!),
  described(Providers.seatAliases.fable!)
]

const claudeCode: ReadonlyArray<Omit<Model, "provider">> = Providers.claudeCodeSeats.map((seat) => ({
  seat,
  label: anthropic.find((model) => model.seat === Providers.expandSeat(seat.slice("claude-code:".length)))?.label ??
    seat
}))

export interface Available {
  readonly models: ReadonlyArray<Model>
  readonly defaultSeat: string | undefined
  readonly workerSeat: string | undefined
  /** The process environment plus what the chosen credentials need. */
  readonly environment: Record<string, string | undefined>
  /** Nothing here can judge, so a worker with no chosen model runs on `workerSeat` instead of being routed. */
  readonly unjudged?: true
}

/** The seat of a terminal opened with no model. Nothing runs on it; `/connect` returns to the setup menu. */
export const unconnected = "none:unconnected"

/** `available` for a person who looks around first: no model, and so none to route or judge with. */
export const withoutModel = (available: Available): Available => ({
  ...available,
  models: [],
  defaultSeat: unconnected,
  workerSeat: unconnected,
  unjudged: true
})

/** The provider keys a person can type for one session, by the variable the seat resolver reads. */
export type KeyVariable = "OPENAI_API_KEY" | "ANTHROPIC_API_KEY"
const keyVariables: ReadonlyArray<KeyVariable> = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]

/** The provider keys read only from the environment, as a sentence lists them. */
export const exportedKeyNames = "CEREBRAS_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY or MOONSHOT_API_KEY"
/** Every provider key a model can run on, as a sentence lists them. */
export const keyNames = `${keyVariables.join(", ")}, ${exportedKeyNames}`

/**
 * `environment` with a key typed for this session. The seat resolver reads the
 * key by name; it is not enumerable, so a child's environment, a spread and
 * JSON all leave it out.
 */
export const withSessionKey = (
  environment: NodeJS.ProcessEnv,
  variable: KeyVariable,
  key: Redacted.Redacted<string>
): NodeJS.ProcessEnv =>
  Object.defineProperty({ ...environment }, variable, { get: () => Redacted.value(key), enumerable: false })

/** A copy of `environment` that keeps a key {@link withSessionKey} hid in it, still hidden. */
const copyOf = (environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const copy = { ...environment }
  for (const variable of keyVariables) {
    const held = Object.getOwnPropertyDescriptor(environment, variable)
    if (held?.enumerable === false) Object.defineProperty(copy, variable, held)
  }
  return copy
}

/** Where a typed key is checked, and whether that is the provider itself or an endpoint this machine names instead. */
export interface KeyCheck {
  readonly url: string
  readonly own: boolean
}

/**
 * Where a key typed for `variable` would be checked, or `undefined` when this
 * machine's settings would not use one: a key file, another OpenAI sign-in, an
 * account pool or a model proxy already decides, or the endpoint is not safe
 * to send a key to.
 */
export const keyCheck = (variable: KeyVariable, environment: NodeJS.ProcessEnv): KeyCheck | undefined => {
  const provider = variable === "OPENAI_API_KEY" ? "openai" : "anthropic"
  const set = (name: string): string | undefined => environment[name] === "" ? undefined : environment[name]
  if (set(`${variable}_FILE`) !== undefined || set("SMITHERS_ACCOUNT_POOL_URL") !== undefined) return undefined
  if (provider === "openai" && (set("SMITHERS_OPENAI_AUTH") ?? "api-key") !== "api-key") return undefined
  if (Endpoint.proxyOrigin(provider, environment) !== undefined) return undefined
  const named = provider === "openai" ? set("SMITHERS_OPENAI_COMPATIBLE_BASE_URL") : undefined
  const endpoint = Endpoint.makeSecure({ url: named ?? Endpoint.providerOrigins[provider], path: "/v1/models" })
  return endpoint._tag === "Success" ? { url: endpoint.success.url, own: named === undefined } : undefined
}

const hostOf = (environment: NodeJS.ProcessEnv, recheck = false): Providers.Host => ({
  environment,
  homeDirectory: homedir(),
  readFile: (path) => {
    try {
      return readFileSync(path, "utf8")
    } catch {
      return undefined
    }
  },
  claudeCode: () => Providers.claudeCodeLogin(environment, { recheck })
})

const poolTransport = RequestExecutor.layer.pipe(
  Layer.provide(KernelHttpClient.layer),
  // Model discovery uses the same credentialed HTTP boundary as model calls.
  // eslint-disable-next-line no-restricted-syntax -- model HTTP, not a tool capability
  Layer.provide(GrantStore.layerNoop),
  Layer.provide(FetchHttpClient.layer)
)

/**
 * Whether the provider refuses `key`, asked by listing its models, which bills
 * nothing. Only a 401 is a refusal: a restricted key may not list models, and
 * an unreachable provider says nothing about the key.
 */
export const keyRefused = (
  variable: KeyVariable,
  { url }: KeyCheck,
  key: Redacted.Redacted<string>,
  executor: Layer.Layer<RequestExecutor.RequestExecutor> = poolTransport
): Effect.Effect<boolean> => {
  const auth = variable === "OPENAI_API_KEY" ? Auth.bearer(key) : Auth.apiKeyHeader("x-api-key", key)
  const version: Record<string, string> = variable === "OPENAI_API_KEY" ? {} : { "anthropic-version": "2023-06-01" }
  return Effect.gen(function*() {
    const headers = yield* auth.sign({ accept: "application/json", ...version })
    const { execute } = yield* RequestExecutor.RequestExecutor
    yield* execute(HttpClientRequest.get(url, { headers }), { modelId: "models" })
    return false
  }).pipe(
    Auth.withRedaction(auth),
    Effect.scoped,
    Effect.provideService(RequestExecutor.Retries, 0),
    Effect.provide(executor),
    Effect.timeout(5000),
    Effect.catch((error) => Effect.succeed(error instanceof ModelError && error.httpStatus === 401))
  )
}

/** `recheck` asks Claude Code again instead of repeating a recent signed-out answer. */
export const detect = (
  environment: NodeJS.ProcessEnv,
  poolExecutor: Layer.Layer<RequestExecutor.RequestExecutor> = poolTransport,
  recheck = false
): Effect.Effect<Available> =>
  Effect.gen(function*() {
    const base = detectWithoutClaude(environment)
    const [claude, poolSeat] = yield* Effect.all([
      Effect.promise(() => Providers.claudeCode(hostOf(base.environment, recheck))),
      NodeControl.accountPoolDefaultModel(base.environment).pipe(
        Effect.provide(poolExecutor),
        Effect.timeout(5000),
        Effect.orElseSucceed(() => undefined)
      )
    ], { concurrency: "unbounded" })
    const models = [...base.models]
    if (claude.available) models.push(...claudeCode.map((model) => ({ ...model, provider: "Claude Code" })))
    if (poolSeat !== undefined && !models.some((model) => model.seat === poolSeat)) {
      models.push({ ...described(poolSeat), provider: "Account pool" })
    }
    return withModels(models, base.environment)
  })

/** The two subscriptions a person can sign in to, each with what is still missing. */
export interface Logins {
  readonly codex: Providers.CodexSubscription
  readonly claude: { readonly available: boolean; readonly reason: string; readonly setupHint: string }
}

/** Reads whether each login exists here, never its contents. A saved login can still be refused by its provider. */
export const logins = (environment: NodeJS.ProcessEnv): Effect.Effect<Logins> => {
  const host = hostOf(environment)
  return Effect.all({
    codex: Effect.promise(() => Providers.codexSubscription(host)),
    claude: Effect.promise(() => Providers.claudeCode(host))
  }, { concurrency: "unbounded" })
}

const subscribed = (model: Model): boolean => model.provider === "Codex subscription"

/**
 * Whether the default model rests only on `SMITHERS_OPENAI_AUTH=chatgpt`. The
 * variable opts in to a Codex login; it does not prove there is one.
 */
export const onlyOptedIn = (available: Available): boolean =>
  available.models.some((model) => model.seat === available.defaultSeat) && available.models.every(subscribed)

/** What `NodeControl.layerSeatEvaluator` can judge on: a gateway key, an account pool, a subscription or OpenRouter. */
const canJudge = ({ environment, models }: Available): boolean =>
  ["AI_GATEWAY_API_KEY", "AI_GATEWAY_API_KEY_FILE", "SMITHERS_ACCOUNT_POOL_URL"].some((name) =>
    (environment[name] ?? "") !== ""
  ) || models.some((model) => subscribed(model) || /^(claude-code|openrouter):/.test(model.seat))

/**
 * What can answer here, or `undefined` when nothing can. An opt-in with no
 * login behind it brings no model, and must not stay the default over one that
 * is connected. The opt-in itself stays set, so an OpenAI key beside it is not
 * billed in its place. The judge never runs on a provider's API key, so a
 * session with nothing else is marked `unjudged`.
 */
export const answering = (
  available: Available,
  readLogins: (environment: NodeJS.ProcessEnv) => Effect.Effect<Logins>
): Effect.Effect<Available | undefined> =>
  Effect.gen(function*() {
    if (available.defaultSeat === undefined) return undefined
    let usable = available
    if (available.models.some(subscribed)) {
      const { codex } = yield* readLogins(available.environment)
      if (!codex.available) {
        if (onlyOptedIn(available)) return undefined
        usable = withModels(available.models.filter((model) => !subscribed(model)), available.environment)
      }
    }
    return canJudge(usable) ? usable : { ...usable, unjudged: true as const }
  })

/** The key-backed seats when a synchronous host is built without a startup scan. */
export const detectWithoutClaude = (environment: NodeJS.ProcessEnv): Available => {
  const host = hostOf(environment)
  const detections = Providers.detect(host).filter((detection) => detection.available)
  const subscribed = detections.some((detection) => detection.id === "codex-subscription")
  const proxied = Endpoint.proxyOrigin("chatgpt", environment) !== undefined
  const models: Array<Model> = []
  for (const detection of detections) {
    // One OpenAI route at a time: the subscription wins over an API key.
    if (detection.id === "openai" && subscribed) continue
    const route = detection.id === "codex-subscription" && proxied ? { proxied } : {}
    for (const model of byProvider[detection.id]) models.push({ ...model, provider: detection.label, ...route })
  }
  if ((environment.ANTHROPIC_API_KEY ?? "") !== "") {
    for (const model of anthropic) models.push({ ...model, provider: "Anthropic" })
  }
  return withModels(models, copyOf(environment))
}

const withModels = (models: ReadonlyArray<Model>, environment: NodeJS.ProcessEnv): Available => ({
  models,
  defaultSeat: environment.SMITHERS_TUI_SEAT ?? models.find((model) => model.seat.startsWith("cerebras:"))?.seat ??
    models.find((model) => model.seat === delegateModels.sol)?.seat ?? models[0]?.seat,
  workerSeat: environment.SMITHERS_TUI_WORKER_SEAT ??
    models.find((model) => !model.seat.startsWith("cerebras:"))?.seat ?? models[0]?.seat,
  environment
})

/**
 * A worker's fallbacks after a provider failure: `SMITHERS_TUI_WORKER_SEATS`
 * when the operator sets it, else `routed`, the backups the worker's route
 * picked, else the routing graph's backups of `seat` (`SeatRouter.backupsOf`)
 * that run here. Never Cerebras or `seat` itself.
 */
export const workerFallbackSeats = (
  seat: string,
  available: Available,
  environment: Readonly<Record<string, string | undefined>>,
  routed?: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const override = environment.SMITHERS_TUI_WORKER_SEATS
  if (override !== undefined) {
    return [
      ...new Set(
        override.split(",").map((id) => id.trim()).filter((id) =>
          id !== "" && id !== seat && !id.startsWith("cerebras:")
        )
      )
    ]
  }
  if (routed !== undefined) return routed
  const alias = graphSeatOf(seat)
  if (alias === undefined) return []
  const here = graphSeats(available)
  return SeatRouter.backupsOf(alias, "other").filter((backup) => here.includes(backup))
}

/** The short names an agent file's `model:` may use instead of `provider:modelId`. */
export const aliases: Readonly<Record<string, string>> = Providers.seatAliases

/** The routing graph's name for `seat`: the alias itself, the alias it expands to, or a `claude-code:` alias. */
const graphSeatOf = (seat: string): SeatRouter.GraphSeat | undefined => {
  const name = seat.startsWith("claude-code:") ? seat.slice("claude-code:".length) : seat
  return SeatRouter.seats.find((alias) => alias === name || aliases[alias] === name)
}

/**
 * The routing graph's seats that run here: those whose provider serves an
 * available seat. A Claude seat runs on an Anthropic key or on Claude Code,
 * whichever `detect` found; the seat resolver picks the same route.
 */
const graphSeats = (available: Available): ReadonlyArray<SeatRouter.GraphSeat> => {
  const providers = new Set(available.models.map((model) => providerOf(model.seat)))
  return SeatRouter.seats.filter((alias) => {
    const provider = providerOf(aliases[alias]!)
    return providers.has(provider) || (provider === "anthropic" && providers.has("claude-code"))
  })
}

/**
 * The catalog a worker routes over, when it may route: the host is judged,
 * something here can judge (`Available.unjudged`), and
 * `SMITHERS_TUI_WORKER_SEAT`, an operator's explicit choice, is unset.
 * The routing graph's seats that run here, less those `spent` says have no
 * credit, and the default system-prompt variants, picked in the same call.
 */
export const routing = (
  available: Available,
  environment: Readonly<Record<string, string | undefined>>,
  judged: boolean,
  spent: (seat: string) => boolean = () => false
): SeatRouter.Service | undefined =>
  !judged || available.unjudged === true || environment.SMITHERS_TUI_WORKER_SEAT !== undefined
    ? undefined
    : {
      // Read at each route, so a model that ran out of credit is skipped from then on.
      candidates: Effect.sync(() => graphSeats(available).filter((alias) => !spent(alias))),
      variants: SeatRouter.defaultVariants
    }

/** The seats an `auto` worker routes over here, in the router's order. */
export const routedSeats = (available: Available): ReadonlyArray<string> => graphSeats(available)

const providerOf = (seat: string): string => seat.slice(0, seat.indexOf(":"))
/** Every provider a seat here names, plus the replay seat the tests drive. */
const knownProviders = new Set([
  "replay",
  ...[
    ...Object.values(delegateModels),
    ...Object.values(aliases),
    ...Object.values(byProvider).flat().map((model) => model.seat),
    ...anthropic.map((model) => model.seat),
    ...claudeCode.map((model) => model.seat)
  ].map(providerOf)
])

/**
 * The seat an agent's declared `model:` names: an alias, or `provider:modelId`
 * for a provider this module knows or `available` lists. Undefined when unknown.
 * A Claude alias stays an alias: the seat resolver runs it on an Anthropic key,
 * or on Claude Code when no key is set.
 */
export const seatOf = (declared: string, available: ReadonlyArray<Model>): string | undefined => {
  const value = declared.trim()
  // Own keys only: `constructor` or `__proto__` is an unknown seat, not an Object.prototype member.
  const alias = Object.hasOwn(aliases, value.toLowerCase()) ? aliases[value.toLowerCase()] : undefined
  if (alias !== undefined) return alias.startsWith("anthropic:") ? value.toLowerCase() : alias
  const colon = value.indexOf(":")
  if (colon <= 0 || colon === value.length - 1) return undefined
  const provider = value.slice(0, colon)
  return knownProviders.has(provider) || available.some((model) => providerOf(model.seat) === provider)
    ? value
    : undefined
}

/**
 * The delegate models this machine can reach: those whose provider serves one
 * of the available seats. A request for any other fails at once instead of
 * becoming a worker tab that fails on its first model call.
 */
export const delegable = (available: ReadonlyArray<Model>): ReadonlyArray<DelegateModel> => {
  const providers = new Set(available.map((model) => providerOf(model.seat)))
  return [
    ...new Set([
      ...Object.keys(delegateModels),
      ...Object.keys(aliases),
      ...available.map((model) => model.seat)
    ])
  ].filter((name) => {
    const seat = (Object.hasOwn(aliases, name) ? aliases[name] : undefined) ?? delegateSeat(name)
    const provider = providerOf(seat)
    return providers.has(provider) || (provider === "anthropic" && providers.has("claude-code"))
  })
}

/**
 * The coordinator's delegate models: those with credit, then, apart, those
 * whose account refused this session, which run only when the person names one.
 */
export const delegateContext = (
  names: ReadonlyArray<DelegateModel>,
  spent: (seat: string) => boolean
): string => {
  const refused = names.filter((name) => spent(delegateSeat(name)))
  const listed = names.filter((name) => !refused.includes(name))
  return `Delegate models (pass as model, not agent): ${listed.join(", ") || "none"}${
    refused.length === 0 ? "" : `\nNo credit this session (pass only with pinned: true): ${refused.join(", ")}`
  }`
}

/** The seat passed to the host for a named delegate model. Claude aliases stay aliases for its resolver. */
export const delegateSeat = (name: DelegateModel): string =>
  Object.hasOwn(delegateModels, name)
    ? delegateModels[name as keyof typeof delegateModels]
    : seatOf(name, []) ?? name

/**
 * A seat's one name on every surface: the picker's label, else the seat
 * catalog's (`Providers.describeSeat`: `GPT-6.1 Sol`, also for an alias), else
 * its model id. A Claude Code seat is named as the model it runs; a replay
 * seat is `replay`.
 */
export const labelOf = (seat: string, available: ReadonlyArray<Model>): string => {
  const bare = seat.startsWith("claude-code:") ? seat.slice("claude-code:".length) : seat
  const expanded = Object.hasOwn(delegateModels, bare)
    ? delegateModels[bare as keyof typeof delegateModels]
    : Providers.expandSeat(bare)
  return available.find((model) => model.seat === seat)?.label ??
    Providers.describeSeat(expanded)?.label ??
    (seat.startsWith("replay:") ? "replay" : seat.slice(seat.indexOf(":") + 1))
}

/** Who runs a worker: its wrapped harness (`claude`, `codex`), else the model answering, as the picker names it. */
export const seatName = (tab: Pick<Tab, "seat" | "activeSeat" | "harness">, models: ReadonlyArray<Model>): string =>
  tab.harness?.vendor ?? labelOf(tab.activeSeat ?? tab.seat, models)

/**
 * The account a seat runs on: its provider, with a Claude alias on the
 * Anthropic key when one is set, else on Claude Code. Every model of one
 * account shares its credit.
 */
export const routeOf = (seat: string, available: ReadonlyArray<Model>): string => {
  const bare = seat.trim().toLowerCase()
  const expanded = Object.hasOwn(delegateModels, bare)
    ? delegateModels[bare as keyof typeof delegateModels]
    : Providers.expandSeat(bare)
  const colon = expanded.indexOf(":")
  const provider = colon < 0 ? expanded : expanded.slice(0, colon)
  if (provider !== "anthropic" || bare.startsWith("anthropic:")) return provider
  const keyed = available.some((model) => model.seat.startsWith("anthropic:"))
  return keyed || !available.some((model) => model.seat.startsWith("claude-code:")) ? provider : "claude-code"
}

/** The providers whose model names mean the same on every machine. */
const portableProviders: ReadonlySet<string> = new Set([
  "anthropic",
  "claude-code",
  "codex",
  "openai",
  "openrouter",
  ...Object.keys(Providers.compatible)
])

/**
 * `seat` as a flow file other people run may name it, or `undefined` when the
 * file cannot: a replay, an unknown provider, or a ChatGPT account only a pool
 * or the model proxy holds, since `codex:` needs a Codex login on the machine.
 * An account pin is dropped, but the kind of login is kept: a ChatGPT login
 * stays `codex:` and a Claude subscription `claude-code:`, because `openai:`
 * and `anthropic:` bill an API key where one is set.
 */
export const portableSeat = (seat: string, available: ReadonlyArray<Model>): string | undefined => {
  const at = seat.indexOf("@")
  const pinned = at >= 0
  const bare = (pinned ? seat.slice(0, at) : seat).trim()
  const expanded = Providers.expandSeat(bare)
  const provider = providerOf(expanded)
  const model = expanded.slice(provider.length + 1)
  if (model === "" || !portableProviders.has(provider) || Providers.isDecisionSeat(expanded)) return undefined
  if (provider === "openai") {
    if (pinned) return `codex:${model}`
    const chatgpt = available.find(subscribed)
    if (chatgpt !== undefined) return chatgpt.proxied === true ? undefined : `codex:${model}`
    const pooled = available.some((each) => each.provider === "Account pool" && providerOf(each.seat) === "openai")
    return pooled ? undefined : expanded
  }
  if (provider === "anthropic") {
    const alias = expanded !== bare
    const keyed = !alias || available.some((each) => providerOf(each.seat) === "anthropic")
    return keyed && !pinned ? expanded : `claude-code:${alias ? bare.toLowerCase() : model}`
  }
  return expanded
}
