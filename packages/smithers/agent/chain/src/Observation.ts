/**
 * A typed, journaled gate observation.
 *
 * A failed gate is never a harness crash: it is recorded in the journal and
 * projected into the next authored link's context so the model corrects it
 * (https://chain.smithers.sh/contract/).
 *
 * @since 0.1.0
 */

import { Schema } from "effect"
import { prefix, toWellFormed } from "./internal/unicode.ts"

/**
 * Which gate produced the observation, or which stage failed.
 *
 * @category models
 * @since 0.1.0
 * @slop
 */
export const Kind = Schema.Literals([
  "shape",
  "fuel",
  "catalog",
  "call_failed",
  "script_failed",
  "denied"
])

/**
 * The decoded form of {@link Kind}.
 *
 * @category models
 * @since 0.1.0
 * @slop
 */
export type Kind = typeof Kind.Type

/**
 * One gate observation: its kind and the prose the next authoring reads.
 *
 * @category models
 * @since 0.1.0
 * @slop
 */
export const Observation = Schema.Struct({
  kind: Kind,
  message: Schema.String
})

/**
 * The decoded form of {@link Observation}.
 *
 * @category models
 * @since 0.1.0
 * @slop
 */
export type Observation = typeof Observation.Type

/**
 * Builds an observation, capping its message at 8192 UTF-16 code units
 * including a truncation marker. The cut never splits a surrogate pair, and
 * an unpaired surrogate in the message becomes U+FFFD, so the message is
 * always text the JSON boundary admits.
 *
 * @category constructors
 * @since 0.1.0
 * @slop
 */
export const make = (kind: Kind, message: string): Observation => {
  const text = toWellFormed(message)
  return {
    kind,
    message: text.length > 8192 ? `${prefix(text, 8192 - "[truncated]".length)}[truncated]` : text
  }
}

/**
 * Renders an observation as one context line for the next author call.
 * Applies the message cap to older journal entries too, then replaces each
 * run of line breaks with one space without changing the journal message.
 *
 * @category projections
 * @since 0.1.0
 * @slop
 */
export const render = (observation: Observation): string => {
  const message = make(observation.kind, observation.message).message
  const line = message.replace(/[\n\v\f\r\u0085\u2028\u2029]+/gu, " ")
  return `[${observation.kind}] ${line}`
}
