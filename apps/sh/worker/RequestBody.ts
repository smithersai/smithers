/** Decode untrusted input once, at the edge. A bad shape is the caller's 400, never a crash. */
import { Effect, Schema } from "effect"

const invalidBody = () => new Error("Invalid JSON request body")

/** Decode the body. The message never repeats what the client sent. `whenEmpty` stands in for an absent body. */
export const readJson = <S extends Schema.ConstraintDecoder<unknown>>(request: Request, schema: S, whenEmpty?: S["Encoded"]): Effect.Effect<S["Type"], Error> =>
  Effect.tryPromise({ try: () => request.text(), catch: invalidBody }).pipe(
    Effect.flatMap((text) => text.trim() === "" && whenEmpty !== undefined
      ? Effect.succeed<unknown>(whenEmpty)
      : Effect.try({ try: () => JSON.parse(text) as unknown, catch: invalidBody })),
    Effect.flatMap((value) => Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(invalidBody))),
  )

export const AddLaunchRequest = Schema.Struct({ requestId: Schema.String })
export const JsonRpcEnvelope = Schema.Struct({
  jsonrpc: Schema.optional(Schema.String),
  id: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

/** Decode what guest code passed. The message names the call and never repeats the input. */
export const sdkInput = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, value: unknown, call: string): Effect.Effect<S["Type"], Error> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(() => new Error(`${call}: invalid arguments. Use smithers_search for the signature.`)))
