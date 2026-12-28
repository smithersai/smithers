import * as Duration from "effect/Duration"
import type * as Fuzz from "../../Fuzz.ts"
import { fuzzError, live, spans } from "./evaluate.ts"

/** @internal */
export interface Resolved {
  readonly seed: string | number | undefined
  readonly deadline: number
  readonly executions: number
  readonly minExecutions: number
  readonly plateau: number
  readonly size: number
  readonly maxShrinks: number
  readonly maxFindings: number
  readonly feedback: ReadonlyArray<Fuzz.Feedback>
  readonly execution: Fuzz.Execution
}

/** @internal */
export const resolve = (options: Fuzz.Options | undefined): Resolved => {
  const checks: ReadonlyArray<readonly [string, number | undefined, number]> = [
    ["executions", options?.executions, 0],
    ["minExecutions", options?.minExecutions, 0],
    ["plateau", options?.plateau, 1],
    ["size", options?.size, 0],
    ["maxShrinks", options?.maxShrinks, 0],
    ["maxFindings", options?.maxFindings, 1]
  ]
  for (const [label, value, minimum] of checks) {
    if (value !== undefined && !(Number.isSafeInteger(value) && value >= minimum)) {
      throw fuzzError("Configuration", `${label} must be a safe integer greater than or equal to ${minimum}`)
    }
  }
  const unbounded = options?.duration === undefined && options?.executions === undefined &&
    options?.plateau === undefined
  const duration = unbounded ? 10_000 : options?.duration === undefined
    ? Infinity
    : Duration.toMillis(Duration.fromInputUnsafe(options.duration))
  return {
    seed: options?.seed,
    deadline: Date.now() + duration,
    executions: options?.executions ?? Infinity,
    minExecutions: options?.minExecutions ?? 0,
    plateau: options?.plateau ?? Infinity,
    size: options?.size ?? 100,
    maxShrinks: options?.maxShrinks ?? 1000,
    maxFindings: options?.maxFindings ?? 1,
    feedback: options?.feedback ?? [spans],
    execution: options?.execution ?? live
  }
}
