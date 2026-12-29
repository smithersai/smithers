import type { DurableObjectStorage } from "@cloudflare/workers-types"
import { Action, Interpreter, RunMetrics } from "@smthrs/flow"
import { CloudflareRuntime, ExecutionObject, ObjectDatabase } from "@smthrs/platform-cloudflare"
import { Effect, Layer, Schema, Semaphore } from "effect"
import type { HttpClient } from "effect/http/HttpClient"
import Research, { layer } from "../.smithers/flows/research/flow.ts"
import type { Researchers } from "./agents.ts"
import { page } from "./page.ts"
import { live as livePages } from "./pages.ts"
import { markdown } from "./report.ts"
import { initialize, readTree, snapshot, type Snapshot } from "./store.ts"
import { Request as ResearchRequest } from "./tree.ts"

export interface Env {
  readonly CAMPAIGN: string
  readonly TOPIC: string
  readonly MAX_RESEARCHERS: string
  readonly OPENAI_API_KEY: string
  /** Days before a closed question is searched again. Empty or absent means never. */
  readonly REVISIT_DAYS?: string
  readonly CALL_TIMEOUT_MS?: string
  readonly TREES: {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(request: Request): Promise<Response> }
  }
}

interface State {
  readonly id: { toString(): string }
  readonly storage: DurableObjectStorage
}

/** The binding is private. The outer Worker only allows its own scheduled handler to start a round. */
const tree = (env: Env) => env.TREES.get(env.TREES.idFromName(env.CAMPAIGN))

export const worker = {
  async scheduled(event: { scheduledTime: number }, env: Env) {
    const response = await tree(env).fetch(new Request(`https://tree/tick/${event.scheduledTime}`, { method: "POST" }))
    if (!response.ok) throw new Error(`Research admission failed (${response.status})`)
    console.info("research.tick", { outcome: await response.text(), scheduledTime: event.scheduledTime })
  },
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    if (request.method !== "GET" || url.pathname !== "/") return new Response(null, { status: 404 })
    return tree(env).fetch(new Request("https://tree/" + url.search, { headers: { accept: request.headers.get("accept") ?? "" } }))
  }
}

/** JSON unless the reader asks for something else, so existing service bindings keep their contract. */
const respond = (report: Snapshot, request: Request, format: string | null) => {
  const accept = request.headers.get("accept") ?? ""
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
  if (format === "md" || (!format && accept.includes("text/markdown"))) {
    return new Response(markdown(report), { headers: { ...headers, "Content-Type": "text/markdown; charset=utf-8" } })
  }
  if (format === "html" || (!format && accept.includes("text/html"))) {
    return new Response(page(report, Date.now()), {
      headers: {
        ...headers,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer"
      }
    })
  }
  return Response.json(report, { headers })
}

const storageOf = (raw: DurableObjectStorage): ExecutionObject.Storage => ({
  get: <A>(key: string) => Effect.promise(() => raw.get<A>(key)),
  put: (key, value) => Effect.promise(() => raw.put(key, value)),
  delete: (key) => Effect.promise(() => raw.delete(key)),
  setAlarm: (time) => Effect.promise(() => raw.setAlarm(time)),
  deleteAlarm: () => Effect.promise(() => raw.deleteAlarm())
})

export const researchObject = <E>(agents: (env: Env) => Layer.Layer<Researchers, E, HttpClient>) =>
  class ResearchTree {
    readonly admission = Semaphore.makeUnsafe(1)
    readonly state: State
    readonly env: Env
    readonly storage: ExecutionObject.Storage

    constructor(state: State, env: Env) {
      this.state = state
      this.env = env
      this.storage = storageOf(state.storage)
    }

    async fetch(request: Request) {
      const url = new URL(request.url)
      const storage = this.storage
      const db = ObjectDatabase.layer(this.state.storage)
      if (request.method === "GET") {
        const offset = Number(url.searchParams.get("offset") ?? 0)
        if (!Number.isSafeInteger(offset) || offset < 0) return new Response(null, { status: 400 })
        const report = await Effect.runPromise(
          Effect.gen(function*() {
            const data = yield* snapshot(offset)
            const active = (yield* storage.get(ExecutionObject.intentKey)) !== undefined
            return { ...data, active }
          }).pipe(Effect.provide(db))
        )
        return respond(report, request, url.searchParams.get("format"))
      }
      const time = Number(/^\/tick\/(\d+)$/u.exec(url.pathname)?.[1])
      if (request.method !== "POST" || !Number.isSafeInteger(time)) return new Response(null, { status: 400 })
      const payload = Schema.decodeUnknownSync(ResearchRequest)({
        topic: this.env.TOPIC,
        maxResearchers: Number(this.env.MAX_RESEARCHERS),
        ...(this.env.REVISIT_DAYS ? { revisitDays: Number(this.env.REVISIT_DAYS) } : {})
      })
      const result = await Effect.runPromise(
        Effect.gen(function*() {
          yield* initialize
          const last = yield* storage.get<number>("research/last")
          if (last !== undefined) {
            if (last >= time) return "duplicate"
            const current = yield* readTree
            if (current && current.leads[0]?.question !== payload.topic) return "conflict"
          }
          const intent = yield* ExecutionObject.intent(Research, { executionId: `research-${time}`, payload })
          return yield* ExecutionObject.start(storage, intent, storage.put("research/last", time)).pipe(
            Effect.as("requested"),
            Effect.catchTag("@smthrs/platform-cloudflare/IntentConflict", () =>
              storage.put("research/last", time).pipe(Effect.as("busy")))
          )
        }).pipe(
          this.admission.withPermit,
          Effect.provide(db),
          RunMetrics.withOrigin({ door: "schedule", actor: "app" })
        )
      )
      return new Response(result, { status: result === "conflict" ? 409 : 200 })
    }

    async alarm() {
      const db = ObjectDatabase.layer(this.state.storage)
      const registration = Interpreter.layerWithImplementations(Research, layer).pipe(
        Layer.provideMerge(Action.layerImplementations),
        Layer.provide(Layer.merge(agents(this.env), livePages))
      )
      await Effect.runPromise(ExecutionObject.alarm(this.storage, {
        flows: [Research],
        runtime: (intent) =>
          CloudflareRuntime.layer({
            hostId: this.state.id.toString(),
            executionId: intent.executionId,
            flow: intent.flow,
            retention: { olderThanMs: 7 * 86_400_000 }
          }, registration).pipe(Layer.provide(db)),
        // Keep the engine journal, releasing the single intent slot as soon as this round settles.
        settledRetentionMs: 0,
        settled: () =>
          Effect.void,
        router: {
          start: () => Effect.die("Research has no child executions"),
          wake: () => Effect.die("Research has no parent execution")
        }
      }))
    }
  }
