/**
 * The shared decoder every surface runs on ingress and on output: closed JSON Schema validation of the contract in
 * `Schema.ts`, then the semantic rules a schema cannot state.
 *
 * - `Counts`: `passedFresh + reused + failed + incomplete === required` (so a cold proof, whose counts allow no
 *   reuse, failure or incompleteness, has `passedFresh === required`).
 * - `Item`: an integrated item has commits, and its last commit is its tip.
 * - `Check`: `passed_fresh` needs at least one passing attempt.
 * - `Revision`: a proof belongs to this revision and means the revision is verified.
 * - `ApprovedGroup`: a group is never wider than the ready queue it was cut from.
 * - `CacheSignal`: `silenced_by_model` names its silence, only it does, and an applied fix says what it changed.
 *
 * @since 1.0.0
 */

import { D, type JsonSchema, type Method, method } from "./Schema.ts"
import type { Inputs, Outputs } from "./Wire.ts"

/**
 * One reason a value does not decode.
 *
 * @category decoding
 * @since 1.0.0
 */
export interface DecodeIssue {
  readonly path: string
  readonly message: string
}

/**
 * A decoded value or the reasons it did not decode.
 *
 * @category decoding
 * @since 1.0.0
 */
export type Decoded<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly issues: ReadonlyArray<DecodeIssue> }

type Rec = { readonly [key: string]: unknown }

const isRecord = (value: unknown): value is Rec => value !== null && typeof value === "object" && !Array.isArray(value)

const patterns = new Map<string, RegExp>()
const patternOf = (source: string): RegExp => {
  const known = patterns.get(source)
  if (known !== undefined) return known
  const made = new RegExp(source, "u")
  patterns.set(source, made)
  return made
}

const sum = (counts: Rec): number =>
  Number(counts["passedFresh"]) + Number(counts["reused"]) + Number(counts["failed"]) + Number(counts["incomplete"])

const countsRule = (value: Rec): string | null =>
  sum(value) === value["required"] ? null : "passedFresh + reused + failed + incomplete must equal required"

const semantic: Readonly<Record<string, (value: Rec) => string | null>> = {
  Counts: countsRule,
  ColdCounts: countsRule,
  WarmCounts: countsRule,
  Item: (value) => {
    if (value["state"] !== "integrated") return null
    const commits = value["commits"] as ReadonlyArray<string>
    return commits.length > 0 && commits.at(-1) === value["tip"]
      ? null
      : "an integrated item ends its commits at its tip"
  },
  Check: (value) =>
    value["status"] !== "passed_fresh" ||
      (value["attempts"] as ReadonlyArray<Rec>).some((attempt) => attempt["status"] === "pass")
      ? null
      : "passed_fresh needs a passing attempt",
  Revision: (value) => {
    const proof = value["proof"]
    if (!isRecord(proof)) return null
    if (proof["oid"] !== value["oid"]) return "a revision's proof names the same revision"
    return value["verification"] === "verified" ? null : "a revision with a proof is verified"
  },
  ApprovedGroup: (value) =>
    Number(value["depth"]) >= Number(value["width"]) ? null : "a group is never wider than the ready queue",
  CacheSignal: (value) => {
    if (value["severity"] !== "non_catastrophic") return null
    const silenced = value["disposition"] === "silenced_by_model"
    if (silenced !== (value["silenceId"] !== null)) return "only silenced_by_model names a silence, and it must"
    return value["disposition"] === "agent_fix_applied" && value["fixSummary"] === null
      ? "an applied fix says what it changed"
      : null
  }
}

const typeMatches = (type: unknown, value: unknown): boolean => {
  switch (type) {
    case "object":
      return isRecord(value)
    case "array":
      return Array.isArray(value)
    case "string":
      return typeof value === "string"
    case "integer":
      return Number.isSafeInteger(value)
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "boolean":
      return typeof value === "boolean"
    default:
      return value === null
  }
}

const check = (schema: JsonSchema, value: unknown, path: string, out: Array<DecodeIssue>): void => {
  const at = path === "" ? "/" : path
  const reference = schema["$ref"]
  if (typeof reference === "string") {
    const name = reference.split("/").at(-1)!
    const before = out.length
    check(D[name]!, value, path, out)
    const rule = semantic[name]
    if (out.length === before && rule !== undefined) {
      const broken = rule(value as Rec)
      if (broken !== null) out.push({ path: at, message: broken })
    }
    return
  }
  const variants = schema["oneOf"] as ReadonlyArray<JsonSchema> | undefined
  if (variants !== undefined) {
    const attempts = variants.map((variant) => {
      const issues: Array<DecodeIssue> = []
      check(variant, value, path, issues)
      return issues
    })
    const matched = attempts.filter((issues) => issues.length === 0).length
    if (matched === 1) return
    if (matched > 1) {
      out.push({ path: at, message: "matches more than one variant" })
      return
    }
    out.push(...attempts.reduce((best, issues) => (issues.length < best.length ? issues : best)))
    return
  }
  const allowed = schema["enum"] as ReadonlyArray<unknown> | undefined
  if (allowed !== undefined) {
    if (!allowed.includes(value)) out.push({ path: at, message: `must be one of ${JSON.stringify(allowed)}` })
    return
  }
  if (!typeMatches(schema["type"], value)) {
    out.push({ path: at, message: `must be ${String(schema["type"])}` })
    return
  }
  if (typeof value === "string") {
    const text = value
    const length = [...text].length
    if (length < Number(schema["minLength"] ?? 0)) out.push({ path: at, message: "is too short" })
    if (length > Number(schema["maxLength"] ?? Infinity)) out.push({ path: at, message: "is too long" })
    const pattern = schema["pattern"]
    if (typeof pattern === "string" && !patternOf(pattern).test(text)) {
      out.push({ path: at, message: "has the wrong form" })
    }
    return
  }
  if (typeof value === "number") {
    if (value < Number(schema["minimum"] ?? -Infinity)) out.push({ path: at, message: "is too small" })
    if (value > Number(schema["maximum"] ?? Infinity)) out.push({ path: at, message: "is too large" })
    return
  }
  if (Array.isArray(value)) {
    if (value.length > Number(schema["maxItems"] ?? Infinity)) out.push({ path: at, message: "has too many items" })
    const items = schema["items"] as JsonSchema
    value.forEach((item, index) => check(items, item, `${path}/${index}`, out))
    return
  }
  if (!isRecord(value)) return
  const keys = Object.keys(value)
  if (keys.length < Number(schema["minProperties"] ?? 0)) out.push({ path: at, message: "has too few members" })
  if (keys.length > Number(schema["maxProperties"] ?? Infinity)) out.push({ path: at, message: "has too many members" })
  const properties = (schema["properties"] ?? {}) as Readonly<Record<string, JsonSchema>>
  for (const key of (schema["required"] ?? []) as ReadonlyArray<string>) {
    if (!Object.hasOwn(value, key)) out.push({ path: `${path}/${key}`, message: "is required" })
  }
  const extra = schema["additionalProperties"]
  for (const key of keys) {
    const member = Object.hasOwn(properties, key) ? properties[key] : extra === false ? undefined : extra
    if (member === undefined) out.push({ path: `${path}/${key}`, message: "is not allowed" })
    else check(member as JsonSchema, value[key], `${path}/${key}`, out)
  }
}

/**
 * Every reason `value` does not satisfy `schema` and its semantic rules; empty when it does.
 *
 * @category decoding
 * @since 1.0.0
 * @throws {never}
 */
export const validate = (schema: JsonSchema, value: unknown): ReadonlyArray<DecodeIssue> => {
  const out: Array<DecodeIssue> = []
  check(schema, value, "", out)
  return out
}

const decodeWith = <A>(schema: JsonSchema, value: unknown): Decoded<A> => {
  const issues = validate(schema, value)
  return issues.length === 0 ? { ok: true, value: value as A } : { ok: false, issues }
}

/**
 * Decode the input of a method.
 *
 * @category decoding
 * @since 1.0.0
 * @throws {never}
 */
export const decodeInput = <M extends Method>(name: M, value: unknown): Decoded<Inputs[M]> =>
  decodeWith(method(name).input, value)

/**
 * Decode the output of a method.
 *
 * @category decoding
 * @since 1.0.0
 * @throws {never}
 */
export const decodeOutput = <M extends Method>(name: M, value: unknown): Decoded<Outputs[M]> =>
  decodeWith(method(name).output, value)

/**
 * Decode a named definition such as `Event`, `Error`, `Proof` or `CacheSilence`.
 *
 * @category decoding
 * @since 1.0.0
 * @throws {never}
 */
export const decodeBody = <A = unknown>(name: string, value: unknown): Decoded<A> =>
  decodeWith({ $ref: `#/$defs/${name}` }, value)
