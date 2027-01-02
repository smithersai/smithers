/**
 * Embed a coding agent as a typed prompt flow. The application owns the
 * runtime, seat resolver, evaluator, quota policy and spend budget.
 *
 * @since 1.0.0
 */

import * as Digest from "@smthrs/core/Digest"
import { OutputContract, PayloadDeclaration } from "@smthrs/engine-store/RunState"
import { Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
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
  /**
   * Names configuration the agent cannot see, such as the model behind the seat,
   * tools, grants or code inside the output schema. The sandbox engine your host
   * selects is not inferred, so include it here when it can change. When the
   * encoded or decoded form of the output has no JSON Schema, describe the whole
   * output schema here, because changes to that form are not detected. Runs
   * recorded under another revision are never continued. Omit it to keep matching
   * runs recorded without one.
   */
  readonly revision?: string | undefined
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
 * A digest of the seat, the system instructions and any revision, never their
 * text. Without a revision the digest covers only the first two, as runs already
 * stored expect.
 */
const declarationOf = (seat: string, system: ReadonlyArray<string> = [], revision?: string) =>
  Digest.digest(JSON.stringify(revision === undefined ? [seat, system] : [seat, system, revision]))

/**
 * A prompt, stored as `{ v2, declaration }`, so a run recorded under other values
 * is never started over. Earlier releases stored `{ v1 }` or a bare string. This
 * release leaves their open runs unsettled, and they refuse its runs. A later
 * change that recorded runs cannot resume under needs the next `vN` key, which
 * this release leaves unclaimed.
 */
const promptOf = (declaration: ReturnType<typeof declarationOf>) =>
  Schema.Struct({ v2: Schema.String, declaration: Schema.Literal(declaration) }).pipe(
    Schema.decodeTo(
      Schema.String.check(Schema.isPattern(/\S/)),
      SchemaTransformation.transform({
        decode: ({ v2 }) => v2,
        encode: (v2) => ({ v2, declaration })
      })
    )
  )

/**
 * Whether an encoded payload holds a stored prompt, whichever declaration it names.
 * A declaration is always the 64 lowercase hexadecimal characters `Digest.digest` returns.
 */
const isStoredPrompt = Schema.is(Schema.Struct({
  prompt: Schema.Struct({
    v2: Schema.String.check(Schema.isPattern(/\S/)),
    declaration: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))
  })
}))

/** The declaration reported for prompts of earlier releases. It is not a digest, so no agent declares it. */
const legacyDeclaration = "legacy-prompt"

/** Whether an encoded payload holds a prompt an earlier release stored, as `{ v1 }` or a bare string. */
const isLegacyPrompt = Schema.is(Schema.Struct({
  prompt: Schema.Union([
    Schema.String.check(Schema.isPattern(/\S/)),
    Schema.Struct({
      v1: Schema.String.check(Schema.isPattern(/\S/)),
      // A prompt that also names `v2` is judged as `v2`, so a malformed one is still refused.
      v2: Schema.optionalKey(Schema.Never)
    })
  ])
}))

/** The declaration reported for prompts of later releases. It is not a digest, so no agent declares it. */
const futureDeclaration = "future-prompt"

/** Whether an encoded payload holds a prompt object, whatever its keys. */
const hasPromptObject = Schema.is(Schema.Struct({ prompt: Schema.Record(Schema.String, Schema.Unknown) }))

/**
 * Whether an encoded payload names a prompt version after `v2`. Only the key is
 * read, because this release cannot know what a later one stores beside it.
 */
const isFuturePrompt = (payload: unknown): boolean =>
  hasPromptObject(payload) && Object.keys(payload.prompt).some((key) => /^v(?:[3-9]|[1-9][0-9]+)$/.test(key))

/**
 * A digest of an output schema's encoded and decoded forms, so two schemas that
 * share a wire type still differ. A form that has no JSON Schema is recorded as
 * unknown rather than refused, because such an output is a valid declaration.
 * Changes within an unknown form go undetected, so `revision` must describe them.
 */
const outputContractOf = (output: Schema.Top): string => {
  const formOf = (schema: Schema.Top) => {
    try {
      return Digest.canonical(Node.schemaIdentity(schema, { onExcessProperty: "error" }))
    } catch {
      return null
    }
  }
  return Digest.digest(JSON.stringify([formOf(output), formOf(Schema.toType(output))]))
}

const define = <const Name extends string, Output extends Schema.Top>(
  name: Name,
  options: Options,
  output: Output
) => {
  if (!options.seat.trim()) throw new TypeError("CodingAgent requires a named seat")
  if (options.revision !== undefined && !options.revision.trim()) {
    throw new TypeError("CodingAgent revision must not be blank")
  }
  // A private copy, so the instructions sent always match the digest stored with each prompt.
  const system = options.system && Object.freeze([...options.system])
  const declaration = declarationOf(options.seat, system, options.revision)
  const declared = Flow.make(name, {
    modelInvocable: false,
    model: options.seat,
    system,
    deadline: options.deadline,
    payload: { prompt: promptOf(declaration) },
    prompt: ({ prompt }) => prompt,
    // Each model turn and call inside the loop is its own durable step, so a new host may re-enter it.
    resumable: true,
    success: output,
    error: AgentAction.AgentFailure
  })
  // The annotated copy keeps the same prompt and action, so its plan does not change.
  const flow: typeof declared = declared
    .annotate(OutputContract, outputContractOf(output))
    .annotate(PayloadDeclaration, {
      value: declaration,
      recorded: (payload: unknown) => {
        // The newest version named decides, so a later release's prompt is never claimed, even if it also holds `v2`.
        if (isFuturePrompt(payload)) return futureDeclaration
        if (isStoredPrompt(payload)) return payload.prompt.declaration
        // No agent matches an earlier format, so its open runs stay open. Anything else is a malformed prompt.
        return isLegacyPrompt(payload) ? legacyDeclaration : undefined
      }
    })
  const implementation = AgentAction.implement(flow.action, {
    seat: options.seat,
    system,
    prompt: flow.prompt
  })
  return {
    /**
     * Native lifecycle operations include poll, interrupt and resume.
     *
     * To reconnect, call `run` or `start` with the same prompt and execution id.
     * If `seat`, `system` or `revision` changed, that call is refused and an open
     * run stays unsettled. On a persistent runtime, a changed output schema is
     * refused too, and `.flow.resume` leaves the open run for a host with the
     * original values.
     *
     * An open run stored in an older or newer prompt format never continues here either.
     * `run` and `start` refuse its id, `.flow.resume` leaves it open, and
     * `.flow.interrupt` cancels it. Runs recorded before the output schema was
     * tracked still settle as refused when only that schema changed.
     */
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
