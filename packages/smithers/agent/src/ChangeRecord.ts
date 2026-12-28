/**
 * Decide what a recorded check proves about a specific set of inputs. The host
 * owns the evidence. This projection does not inspect files or run commands.
 *
 * @since 1.0.0
 */

/**
 * Complete content identities, never the command's credentials or environment
 * variables. Include the test definition, runner and arguments in implementation,
 * and toolchain and relevant settings in environment. When a dependency cannot
 * be identified the host must omit the entire identity.
 *
 * @category models
 * @since 1.0.0
 */
export interface Identity {
  readonly implementation: string
  readonly environment: string
  readonly inputs: Readonly<Record<string, string>>
}

/**
 * A settled command has a numeric exit code. An interrupted command with no
 * settlement must remain unknown, even if it appears to have written output.
 *
 * @category models
 * @since 1.0.0
 */
export interface Attempt {
  readonly started?: Identity | undefined
  readonly finished?: Identity | undefined
  readonly exitCode?: number | undefined
  /** Only the host that actually reused a previous success sets this. */
  readonly reused?: boolean | undefined
}

/**
 * How a recorded check applies to the current inputs.
 *
 * @category models
 * @since 1.0.0
 */
export type Status = "passed" | "failed" | "reused" | "stale" | "unknown" | "not-run"

/**
 * The result of comparing a check with the current inputs and the reason for it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Verdict {
  readonly status: Status
  readonly reason: string
}

const nonblank = (value: string): boolean => typeof value === "string" && value.trim() !== ""

const complete = (identity: Identity | undefined): identity is Identity =>
  identity !== undefined && nonblank(identity.implementation) && nonblank(identity.environment) &&
  Object.keys(identity.inputs).length !== 0 &&
  Object.entries(identity.inputs).every(([key, value]) => nonblank(key) && nonblank(value))

const difference = (a: Identity, b: Identity): string | undefined => {
  if (a.implementation !== b.implementation) return "Check definition changed"
  if (a.environment !== b.environment) return "Environment changed"
  const keys = Object.keys(a.inputs)
  if (keys.length !== Object.keys(b.inputs).length) return "Input set changed"
  if (keys.some((key) => !Object.hasOwn(b.inputs, key) || a.inputs[key] !== b.inputs[key])) return "Inputs changed"
  return undefined
}

/**
 * Compare one recorded attempt with current evidence. A successful exit alone
 * is historical information. Only complete, matching evidence can count for
 * the current revision. This decision never grants permission to rerun a check.
 *
 * @category evidence
 * @since 1.0.0
 */
export const evaluate = (attempt: Attempt | undefined, current: Identity | undefined): Verdict => {
  if (attempt === undefined) return { status: "not-run", reason: "No attempt recorded" }
  const { started, finished, exitCode } = attempt
  if (exitCode === undefined || !Number.isSafeInteger(exitCode) || exitCode < 0 || exitCode > 255) {
    return { status: "unknown", reason: "No confirmed exit" }
  }
  if (!complete(started) || !complete(finished)) {
    return { status: "unknown", reason: "Run inputs unverified" }
  }
  const during = difference(started, finished)
  if (during !== undefined) return { status: "stale", reason: during + " during the check" }
  if (!complete(current)) return { status: "unknown", reason: "Current inputs unverified" }
  const since = difference(finished, current)
  if (since !== undefined) return { status: "stale", reason: since + " after the check" }
  if (exitCode !== 0) return { status: "failed", reason: "Exit " + exitCode }
  return attempt.reused === true
    ? { status: "reused", reason: "All declared inputs match" }
    : { status: "passed", reason: "Exit 0 on matching inputs" }
}

/**
 * A named entry in the caller's required check list. Supply the most recent
 * attempt, including any incomplete one, instead of an older successful result.
 *
 * @category models
 * @since 1.0.0
 */
export interface Check {
  readonly name: string
  readonly attempt?: Attempt | undefined
  readonly current?: Identity | undefined
}

/**
 * A change can only satisfy a nonempty list of uniquely named checks. Preserve
 * the entire list, including failures and missing attempts, for review.
 *
 * @category evidence
 * @since 1.0.0
 */
export const assess = (required: ReadonlyArray<Check>) => {
  // Array.from visits empty slots. A missing requirement cannot silently pass.
  const checks = Array.from(required, (entry: Check | undefined) => ({
    name: entry?.name ?? "",
    ...evaluate(entry?.attempt, entry?.current)
  }))
  const names = checks.map(({ name }) => name.trim())
  const verified = names.length > 0 && !names.includes("") && new Set(names).size === names.length &&
    checks.every(({ status }) => status === "passed" || status === "reused")
  return { version: 1 as const, verified, checks }
}
