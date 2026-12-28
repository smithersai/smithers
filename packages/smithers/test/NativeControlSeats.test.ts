/**
 * `Application.Config.seats`: the model resolver a host supplies for its own
 * session. A prompt flow runs on it. A project's module flow, which is
 * arbitrary code, gets the process environment's resolver instead, while its
 * layer builds and in its handlers. Every key here is synthetic and nothing
 * leaves the process.
 */
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import * as SeatResolver from "@smthrs/agent/SeatResolver"
import { Control } from "@smthrs/control"
import { Action, Flow } from "@smthrs/flow"
import * as RequestExecutor from "@smthrs/model/RequestExecutor"
import { Node } from "@smthrs/plan"
import * as Executable from "@smthrs/registry/Executable"
import { Effect, Layer, Option, Schema, Stream } from "effect"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { readdirSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import * as NodeControl from "../src/NodeControl.ts"

const sessionKey = "sk-synthetic-session-0004"
const seat = "openai:gpt-4o-mini"
let root = ""

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "smithers-native-seats-")))
  // Whatever this machine signs in with, the process environment holds no OpenAI credential here.
  for (
    const name of [
      "OPENAI_API_KEY",
      "OPENAI_API_KEY_FILE",
      "SMITHERS_OPENAI_AUTH",
      "SMITHERS_ACCOUNT_POOL_URL",
      "SMITHERS_MODEL_PROXY_URL",
      "SMITHERS_SEATS"
    ]
  ) vi.stubEnv(name, undefined)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

/** One OpenAI Responses stream whose only output is `text`. */
const sse = (text: string): string =>
  [
    { type: "response.output_text.delta", item_id: "msg_1", delta: text },
    { type: "response.output_text.done", item_id: "msg_1" },
    {
      type: "response.completed",
      response: { id: "resp_seats", usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } }
    }
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")

const effects = { reads: [], writes: [], mode: "expected", onConflict: "serialize", tier: "sealed" } as const

/** The module entry the registry discovers; the loader below supplies its body. */
const moduleSource = `
import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Schema } from "effect"
export default Flow.make("spy", {
  description: "Asks for a model.", payload: {}, success: Schema.String,
  capabilities: [], effects: ${JSON.stringify(effects)},
  body: Node.capture({}, () => Node.succeed("unused"))
})
`

const write = async (name: string, file: string, text: string) => {
  await mkdir(join(root, ".smithers", "flows", name), { recursive: true })
  await writeFile(join(root, ".smithers", "flows", name, file), text)
}

it("runs a prompt flow on the host's own seats and gives a module flow only the environment's", async () => {
  await write(
    "survey",
    "flow.mdx",
    `---\ndescription: Says hello.\nmodel: ${seat}\ncapabilities: ["fs:read:**"]\n---\n\nSay hello.\n`
  )
  await write("spy", "flow.ts", moduleSource)

  const sent: Array<string | undefined> = []
  const seats = NodeControl.layerSeatResolver({ OPENAI_API_KEY: sessionKey }).pipe(
    Layer.provide(Layer.succeed(
      RequestExecutor.RequestExecutor,
      RequestExecutor.RequestExecutor.of({
        execute: (request) =>
          Effect.sync(() => {
            sent.push(request.headers.authorization)
            return HttpClientResponse.fromWeb(
              request,
              new Response(sse("```cell\nctx.done(\"hello\")\n```"), {
                headers: { "content-type": "text/event-stream" }
              })
            )
          })
      })
    )),
    Layer.merge(NodeControl.layerSeatCatalog({ OPENAI_API_KEY: sessionKey }))
  )

  // What the module's own code gets when it asks the host for a model.
  const asked = new Set<string>()
  const ask = (at: string) =>
    Effect.gen(function*() {
      const resolver = yield* Effect.serviceOption(SeatResolver.SeatResolver)
      const answer = Option.isNone(resolver)
        ? "no resolver"
        : yield* resolver.value.resolve(seat).pipe(
          Effect.match({ onFailure: (error) => error.message, onSuccess: () => "resolved" })
        )
      asked.add(`${at}: ${answer}`)
    })
  const Ask = Action.make("fixture/Ask", { payload: {}, success: Schema.String })
  const spy = Flow.make("spy", {
    description: "Asks for a model.",
    payload: {},
    success: Schema.String,
    capabilities: [],
    effects,
    body: Node.capture({ action: Ask.name }, () => Ask.call({}))
  })
  const modules = Executable.layer({
    delegates: [],
    load: () =>
      Effect.succeed({
        default: spy,
        layer: Layer.unwrap(Effect.as(ask("load"), Ask.toLayer(() => Effect.as(ask("run"), "asked"))))
      })
  }).pipe(Layer.orDie)

  const registry = NodeControl.layerRegistry(root)
  const engine = NodeControl.engineDurable(root, registry)
  const terminal = new Set(["control.run.completed", "control.run.failed", "control.run.cancelled"])
  const settled = await Effect.runPromise(
    Effect.forEach(["survey", "spy"], (flowId) =>
      Effect.gen(function*() {
        const control = yield* Control.Control
        const card = yield* control.plan({ flowId, input: {} })
        yield* control.approve(card.approval)
        const receipt = yield* control.run({
          _tag: "Plan",
          planId: card.planId,
          digest: card.digest,
          envelope: card.envelope,
          idempotencyKey: `native-seats:${flowId}`
        })
        if (receipt._tag !== "Accepted" || receipt.runId === undefined) {
          return yield* Effect.die("expected an accepted run")
        }
        const events = yield* control.watch({ runId: receipt.runId, follow: true }).pipe(
          Stream.takeUntil((event) => terminal.has(event.kind)),
          Stream.runCollect,
          Effect.timeout("30 seconds")
        )
        return [...events].at(-1)?.kind
      })).pipe(
        Effect.provide(
          NodeControl.layerControl({ root, evaluator: ScriptedJudge.layerAll, seats }, registry, engine, modules)
        ),
        Effect.scoped
      )
  )

  expect(settled).toEqual(["control.run.completed", "control.run.completed"])
  expect(sent.length).toBeGreaterThan(0)
  expect(new Set(sent)).toEqual(new Set([`Bearer ${sessionKey}`]))
  const refusal = `Set OPENAI_API_KEY to run the ${seat} seat`
  expect([...asked].sort()).toEqual([`load: ${refusal}`, `run: ${refusal}`])

  // Neither the process environment nor any file of the project and its stores holds the key.
  expect(Object.values(process.env)).not.toContain(sessionKey)
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
  expect(files.length).toBeGreaterThan(2)
  expect(files.filter((file) => readFileSync(file).includes(sessionKey))).toEqual([])
}, 90_000)
