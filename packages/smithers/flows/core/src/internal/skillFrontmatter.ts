/**
 * Agent Skills frontmatter support.
 *
 * Governing contracts:
 * `packages/smithers/flows/core/docs/api.md`, published as https://smithers.sh/docs/reference/api/core,
 * and https://agentskills.io/specification.
 *
 * @since 0.0.0
 */

import * as Result from "effect/Result"
import { isMap, isScalar, parseDocument, visit } from "yaml"

const openingFence = /^(?:\uFEFF)?---[ \t]*(?:\r?\n|$)/
const closingFence = /^---[ \t]*(?=\r?\n|$)/m

const summarizeIssue = (issue: {
  readonly message: string
  readonly linePos?: ReadonlyArray<{ readonly line: number; readonly col: number }> | undefined
}): string => {
  // `split` always yields at least one element, so both cuts are total: the
  // first drops the parser's own position suffix, the second drops the source
  // snippet it appends after a newline. Neither the offending line nor the
  // token it contains may reach a caller's log.
  const summary = issue.message.split(" at line ")[0]!.split(/\r?\n/, 1)[0]!.slice(0, 120)
  const position = issue.linePos?.[0]
  /* v8 ignore next -- every yaml parser issue carries a position; the fallback keeps the summary total if one ever does not */
  return position === undefined ? summary : `${summary} at line ${position.line}, column ${position.col}`
}

// Keys that re-point a prototype when a consumer copies the record with
// `Object.assign`, spread into a plain object, or a `for...in` assignment.
// YAML stores them as own properties at every depth, so a third-party SKILL.md
// could smuggle one into `extra` or a nested mapping.
const reservedKeys: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"])

/**
 * Checks each container once, tracking the active path separately to distinguish
 * a recursive alias from multiple aliases to the same verified mapping.
 *
 * @since 1.0.0-rc.18
 * @category parsing
 */
export const findRefusal = (root: unknown): string | undefined => {
  const ancestors = new WeakSet<object>()
  const verified = new WeakSet<object>()
  const walk = (value: unknown): string | undefined => {
    if (typeof value !== "object" || value === null || verified.has(value)) {
      return undefined
    }
    if (ancestors.has(value)) {
      return "Skill frontmatter must not contain a recursive alias"
    }
    ancestors.add(value)
    for (const [key, entry] of Object.entries(value)) {
      if (reservedKeys.has(key)) {
        return `Skill frontmatter must not use the reserved key ${key}`
      }
      const nested = walk(entry)
      if (nested !== undefined) {
        return nested
      }
    }
    ancestors.delete(value)
    verified.add(value)
    return undefined
  }
  return walk(root)
}

/**
 * Separates leading SKILL.md frontmatter from its markdown body.
 *
 * @since 0.0.0
 * @category parsing
 * @slop
 */
export const split = (text: string): { readonly frontmatter: string | undefined; readonly body: string } => {
  const opening = openingFence.exec(text)
  if (opening === null) {
    return { frontmatter: undefined, body: text }
  }

  const rest = text.slice(opening[0].length)
  const closing = closingFence.exec(rest)
  if (closing === null) {
    return { frontmatter: undefined, body: text }
  }

  const body = rest.slice(closing.index + closing[0].length)
  return {
    frontmatter: rest.slice(0, closing.index),
    body: body.replace(/^\r?\n/, "")
  }
}

/**
 * Parses complete Agent Skills YAML using YAML's failsafe schema. Failsafe
 * parsing preserves scalar strings while accepting unmodified third-party
 * frontmatter, including folded and literal block scalars. A mapping at any
 * depth that uses the reserved key `__proto__`, `constructor`, or `prototype`
 * is refused, as is an alias that refers back to its own anchor. Every mapping
 * key must be a scalar string; parsing and conversion emit no host warnings.
 *
 * @since 0.0.0
 * @category parsing
 * @slop
 */
export const parse = (frontmatter: string): Result.Result<Record<string, unknown>, string> => {
  let value: unknown
  try {
    const document = parseDocument(frontmatter, {
      schema: "failsafe",
      uniqueKeys: true,
      logLevel: "silent"
    })

    if (document.errors.length > 0) {
      return Result.fail(document.errors.slice(0, 3).map(summarizeIssue).join("; "))
    }
    if (!isMap(document.contents)) {
      return Result.fail("Skill frontmatter must be a YAML mapping")
    }

    // Inspect the syntax tree before conversion can stringify collection keys.
    // Visiting aliases does not expand them, so the conversion guard still owns
    // alias limits and recursive values.
    let invalidKey = false
    visit(document, {
      Pair: (_, pair) => {
        if (!isScalar(pair.key)) {
          invalidKey = true
          return visit.BREAK
        }
      }
    })
    if (invalidKey) {
      return Result.fail("Skill frontmatter mapping keys must be scalar strings")
    }

    value = document.toJS()
  } catch {
    // Conversion can reject aliases. Keep the expansion guard enabled and
    // discard exception messages, which may contain source text.
    return Result.fail("Skill frontmatter could not be parsed or converted from YAML")
  }
  /* v8 ignore next 3 -- a yaml mapping always converts to a non-null object; the guard is defensive against a parser change */
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return Result.fail("Skill frontmatter must be a YAML mapping")
  }
  const refusal = findRefusal(value)
  if (refusal !== undefined) {
    return Result.fail(refusal)
  }
  const result = Object.create(null) as Record<string, unknown>
  for (const [key, entry] of Object.entries(value)) {
    Object.defineProperty(result, key, {
      value: entry,
      enumerable: true,
      writable: false,
      configurable: false
    })
  }
  return Result.succeed(Object.freeze(result))
}
