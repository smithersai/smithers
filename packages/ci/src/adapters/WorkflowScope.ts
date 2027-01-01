/**
 * What a workflow's expressions mean before the run: the scope of one matrix
 * cell under one event, with the `inputs` a local composite action or reusable
 * workflow receives, the text an expression fills, and what an `if:` resolves
 * to under both events a local run stands for.
 *
 * @since 1.0.0
 */

import type { Obligation } from "../chain/index.ts"
import { canonicalDigest } from "../chain/index.ts"
import * as Expression from "../inventory/Expression.ts"

/**
 * An obligation's condition.
 *
 * @category models
 * @since 1.0.0
 */
export type Condition = Obligation["condition"]

/**
 * One typed matrix cell.
 *
 * @category models
 * @since 1.0.0
 */
export type Cell = Readonly<Record<string, string | number | boolean>>

/**
 * The `inputs` context of a local composite action or reusable workflow, by lower-case name.
 *
 * @category models
 * @since 1.0.0
 */
export type Inputs = ReadonlyMap<string, Expression.Context>

/**
 * A condition with the witness that proves it `no`.
 *
 * @category models
 * @since 1.0.0
 */
export interface Proven {
  readonly condition: Condition
  readonly proof: string | null
}

/**
 * Whether a value is a plain mapping.
 *
 * @category syntax
 * @since 1.0.0
 * @throws {never}
 */
export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

/**
 * A value as a mapping, or an empty one.
 *
 * @category syntax
 * @since 1.0.0
 * @throws {never}
 */
export const record = (value: unknown): Readonly<Record<string, unknown>> => isRecord(value) ? value : {}

/**
 * A value as non-blank text, or `null`.
 *
 * @category syntax
 * @since 1.0.0
 * @throws {never}
 */
export const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value : null

/**
 * Where an expression of one matrix cell is evaluated under `event`, with the `inputs` it receives when it has any.
 *
 * @category expressions
 * @since 1.0.0
 * @throws {never}
 */
export const scopeOf = (cell: Cell, event: string, inputs?: Inputs): Expression.Scope => {
  const matrix = new Map(Object.entries(cell).map(([axis, value]) => [axis.toLowerCase(), value]))
  return {
    context: (name) =>
      name === "matrix"
        ? Expression.fields((axis) => matrix.has(axis) ? Expression.value(matrix.get(axis)!) : undefined)
        : name === "github"
        ? Expression.fields((field) =>
          field === "event_name" ? Expression.value(event) : Expression.unknown(`github.${field}`)
        )
        : name === "secrets"
        ? Expression.fields((secret) => ({ kind: "secret", name: secret }), true)
        : name === "inputs" && inputs !== undefined
        ? Expression.fields((input) => inputs.get(input))
        : Expression.unknown(name),
    status: { success: true, always: true, cancelled: false, failure: false }
  }
}

/**
 * A text with every expression filled, or the blocker that keeps it from being known before the run.
 *
 * @category expressions
 * @since 1.0.0
 * @throws {never}
 */
export const filled = (
  written: string,
  scope: Expression.Scope
): { readonly text: string } | { readonly blocker: string } => {
  const result = Expression.fill(written, scope)
  if (result.kind === "secret") return { blocker: `secret:${result.name}` }
  if (result.kind === "problem" || result.parts.some((part) => typeof part !== "string")) {
    return { blocker: "expression" }
  }
  return { text: result.parts.join("") }
}

/**
 * What an `if:` resolves to under both events a local run stands for.
 *
 * @category expressions
 * @since 1.0.0
 * @throws {never}
 */
export const conditionOf = (
  written: unknown,
  cell: Cell,
  events: ReadonlyArray<string>,
  inputs?: Inputs
): Proven & { readonly blocker: string | null } => {
  if (written === undefined || written === null) return { condition: "yes", proof: null, blocker: null }
  const source = typeof written === "boolean" ? String(written) : typeof written === "string" ? written : null
  const expression = source === null ? undefined : Expression.whole(source, true)
  if (expression === undefined) return { condition: "unknown", proof: null, blocker: null }
  const verdicts = events.map((event) => Expression.evaluate(expression, scopeOf(cell, event, inputs)))
  const secret = verdicts.find((verdict) => verdict.kind === "secret")
  if (secret !== undefined && secret.kind === "secret") {
    return { condition: "unknown", proof: null, blocker: `secret:${secret.name}` }
  }
  const values = verdicts.map((verdict) =>
    verdict.kind === "ok" && verdict.residual.kind === "literal" ? Expression.truthy(verdict.residual.value) : null
  )
  if (values.some((value) => value === null) || new Set(values).size !== 1) {
    return { condition: "unknown", proof: null, blocker: null }
  }
  return values[0] === true
    ? { condition: "yes", proof: null, blocker: null }
    : { condition: "no", proof: canonicalDigest(["if", expression, events, cell]), blocker: null }
}

/**
 * Two conditions that must both hold: `no` when either is, else `unknown` when either is.
 *
 * @category expressions
 * @since 1.0.0
 * @throws {never}
 */
export const both = (a: Proven, b: Proven): Proven =>
  a.condition === "no"
    ? { condition: a.condition, proof: a.proof }
    : b.condition === "no"
    ? { condition: b.condition, proof: b.proof }
    : a.condition === "unknown"
    ? { condition: a.condition, proof: a.proof }
    : { condition: b.condition, proof: b.proof }

/**
 * Whether an `if:` calls a status function that lets its job run after a needed job was skipped.
 *
 * @category expressions
 * @since 1.0.0
 * @throws {never}
 */
export const guardsStatus = (written: unknown): boolean =>
  typeof written === "string" && /\b(?:always|failure|cancelled)\s*\(/.test(written)

/**
 * The `inputs` a local composite action or reusable workflow receives: each input the caller's `with:` gives, else its
 * declared default, filled in the caller's scope. An input filled from a secret reads as that secret, and one the run
 * alone decides stays unknown; a declared input given nothing is empty (`false` or `0` when typed so).
 *
 * @category expressions
 * @since 1.0.0
 * @throws {never}
 */
export const inputsFrom = (declared: unknown, given: unknown, scope: Expression.Scope): Inputs => {
  const declarations = new Map(Object.entries(record(declared)).map(([name, spec]) => [name.toLowerCase(), spec]))
  const values = new Map(Object.entries(record(given)).map(([name, value]) => [name.toLowerCase(), value]))
  const inputs = new Map<string, Expression.Context>()
  for (const name of new Set([...declarations.keys(), ...values.keys()])) {
    const spec = record(declarations.get(name))
    const type = spec["type"]
    const raw = values.has(name) ? values.get(name) : spec["default"]
    if (typeof raw === "number" || typeof raw === "boolean") {
      inputs.set(name, Expression.value(raw))
      continue
    }
    if (typeof raw !== "string") {
      inputs.set(name, Expression.value(type === "boolean" ? false : type === "number" ? 0 : ""))
      continue
    }
    const result = Expression.fill(raw, scope)
    if (result.kind === "secret") inputs.set(name, { kind: "secret", name: result.name })
    else if (result.kind === "problem" || result.parts.some((part) => typeof part !== "string")) {
      inputs.set(name, Expression.unknown(`inputs.${name}`))
    } else {
      const written = result.parts.join("")
      inputs.set(
        name,
        Expression.value(
          type === "boolean" && /^(?:true|false)$/.test(written)
            ? written === "true"
            : type === "number" && written.trim().length > 0 && Number.isFinite(Number(written))
            ? Number(written)
            : written
        )
      )
    }
  }
  return inputs
}

const SECRET = /\bsecrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*'([^']+)'\s*\])/

/**
 * The first secret a value reads, as a blocker (`secret:NPM_TOKEN`, or `secret:inherit` for inherited secrets), or
 * `null`.
 *
 * @category expressions
 * @since 1.0.0
 * @throws {never}
 */
export const secretIn = (value: unknown): string | null => {
  if (value === undefined) return null
  const json = JSON.stringify(value)
  if (/"secrets"\s*:\s*"inherit"/.test(json)) return "secret:inherit"
  const found = SECRET.exec(json)
  return found === null ? null : `secret:${found[1] ?? found[2]}`
}
