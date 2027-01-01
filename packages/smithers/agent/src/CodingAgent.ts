/**
 * Embed a coding agent as a typed prompt flow. The application owns the
 * runtime, seat resolver, evaluator, quota policy and spend budget.
 *
 * @since 1.0.0
 */

import { Flow, Interpreter } from "@smthrs/flow"
import type * as Duration from "effect/Duration"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import * as Agent from "./Agent.ts"
import * as AgentAction from "./AgentAction.ts"

/**
 * Stable configuration shared by every run of a named agent.
 *
 * @category models
 * @since 1.0.0
 */
export interface Options {
  /** A name resolved by the application's SeatResolver. */
  readonly seat: string
  /** Instructions appended to the host's teaching. */
  readonly system?: ReadonlyArray<string> | undefined
  /** Wall-clock allowance from the first durable start, including parks. */
  readonly deadline?: Duration.Input | undefined
}

/**
 * Reuse an execution id to join the same request. Omit it for fresh work.
 *
 * @category models
 * @since 1.0.0
 */
export interface RunOptions {
  readonly executionId?: string | undefined
}

/**
 * A prompt, stored as `{ v1 }`. Releases whose runs could not resume stored a
 * bare string, so each side refuses the other's runs instead of starting them
 * over. A later change that recorded runs cannot resume under needs a new key.
 */
const Prompt = Schema.Struct({ v1: Schema.String }).pipe(
  Schema.decodeTo(
    Schema.String.check(Schema.isPattern(/\S/)),
    SchemaTransformation.transform({
      decode: ({ v1 }) => v1,
      encode: (v1) => ({ v1 })
    })
  )
)

const define = <const Name extends string, Output extends Schema.Top>(
  name: Name,
  options: Options,
  output: Output
) => {
  if (!options.seat.trim()) throw new TypeError("CodingAgent requires a named seat")
  const flow = Flow.make(name, {
    modelInvocable: false,
    model: options.seat,
    system: options.system,
    deadline: options.deadline,
    payload: { prompt: Prompt },
    prompt: ({ prompt }) => prompt,
    // Each model turn and call inside the loop is its own durable step, so a new host may re-enter it.
    resumable: true,
    success: output,
    error: AgentAction.AgentFailure
  })
  const implementation = AgentAction.implement(flow.action, {
    seat: options.seat,
    system: options.system,
    prompt: flow.prompt
  })
  return {
    /** Native lifecycle operations include poll, interrupt and resume. */
    flow,
    /** Register once in the application's runtime, before accepting work. */
    layer: Interpreter.layerWithImplementations(flow, implementation),
    /** Wait for the decoded answer. */
    run: (prompt: string, options?: RunOptions) => flow.execute({ prompt }, { executionId: options?.executionId }),
    /** Return the execution id as soon as the engine admits the request. */
    start: (prompt: string, options?: RunOptions) =>
      flow.execute({ prompt }, { executionId: options?.executionId, discard: true })
  }
}

/**
 * A prompt flow with its registration layer and typed application calls.
 *
 * @category models
 * @since 1.0.0
 */
export type CodingAgent<Name extends string, Output extends Schema.Top> = ReturnType<typeof define<Name, Output>>

/**
 * Declare a coding agent. Choose a stable name unique within the runtime.
 * Answers are strings by default. Supply an Effect schema for typed results.
 * Provide EventSink alongside the host to observe the run.
 *
 * @category constructors
 * @since 1.0.0
 */
export function make<const Name extends string, Output extends Schema.Top>(
  name: Name,
  options: Options & { readonly output: Output }
): CodingAgent<Name, Output>
export function make<const Name extends string>(
  name: Name,
  options: Options & { readonly output?: undefined }
): CodingAgent<Name, typeof Schema.String>
export function make<const Name extends string, Output extends Schema.Top>(
  name: Name,
  options: Options & { readonly output?: Output | undefined }
): CodingAgent<Name, Output> | CodingAgent<Name, typeof Schema.String> {
  return options.output === undefined ? define(name, options, Schema.String) : define(name, options, options.output)
}

/**
 * Compose the standard loop and sandbox with an empty catalog and no grants
 * unless the application supplies them. A custom sandbox or steering source
 * can instead provide the underlying AgentAction.Host and Agent services.
 *
 * @category layers
 * @since 1.0.0
 */
export const layerHost = (host: Partial<AgentAction.Host> = {}) => {
  const maxFrames = host.maxFrames ?? 8
  if (!Number.isSafeInteger(maxFrames) || maxFrames < 1) {
    throw new RangeError("CodingAgent maxFrames must be a positive safe integer")
  }
  return Layer.mergeAll(
    Agent.layer,
    Agent.layerDefaults,
    AgentAction.layerHost({
      ...host,
      capabilityEnvelope: host.capabilityEnvelope ?? [],
      limits: { ...host.limits, calls: host.limits?.calls ?? 8 },
      maxFrames
    })
  )
}
