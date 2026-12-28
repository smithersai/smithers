/**
 * The UI's only door to the debugger: the same commands MCP and the command
 * line call, over the same HTTP surface. The UI holds no state the commands
 * don't return.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Schemas from "../catalog/Schemas.ts"

export class ApiError extends Schema.TaggedError<ApiError>()("debugger/ApiError", {
  message: Schema.String
}) {}

export interface Shape {
  readonly scripts: Effect.Effect<typeof Schemas.ScriptList.Type, ApiError>
  readonly runs: Effect.Effect<typeof Schemas.RunList.Type, ApiError>
  /** At most one run: the script's newest, however old it is. */
  readonly newestRun: (scriptId: string) => Effect.Effect<typeof Schemas.RunList.Type, ApiError>
  readonly show: (runId: string) => Effect.Effect<typeof Schemas.RunView.Type, ApiError>
  readonly start: (scriptId: string, revision: number, input: string) => Effect.Effect<typeof Schemas.Started.Type, ApiError>
}

export class Api extends Context.Service<Api, Shape>()("debugger/Api") {}

const call = <S extends Schema.Top>(command: string, input: unknown, schema: S): Effect.Effect<S["Type"], ApiError, S["DecodingServices"]> =>
  Effect.gen(function*() {
    const body = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(`/${command}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
          signal
        })
        return await response.json() as { ok?: boolean; data?: unknown; error?: { message?: string } }
      },
      catch: () => new ApiError({ message: "The debugger is not answering" })
    })
    if (body.ok !== true) return yield* new ApiError({ message: body.error?.message ?? "The command failed" })
    return yield* Schema.decodeUnknownEffect(schema)(body.data).pipe(
      Effect.mapError(() => new ApiError({ message: `${command} returned an unexpected shape` }))
    )
  })

/** The API of the debugger that served this page. */
export const layerHttp: Layer.Layer<Api> = Layer.succeed(Api, {
  scripts: call("script/list", {}, Schemas.ScriptList),
  runs: call("run/list", { limit: 100 }, Schemas.RunList),
  newestRun: (script) => call("run/list", { script, limit: 1 }, Schemas.RunList),
  show: (run) => call("run/show", { run }, Schemas.RunView),
  start: (id, revision, input) => call("script/run", { id, revision, input }, Schemas.Started)
})
