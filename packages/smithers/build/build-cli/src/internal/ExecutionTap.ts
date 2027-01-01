/**
 * Records, as an execution runs, what each target's cache lookup answered and
 * the digests of what it stored or replayed, for `TargetReport.evidence`.
 *
 * A tap is made only when an execution asks for evidence, so an ordinary run
 * pays for no digest.
 *
 * @since 1.0.0
 */

import { createHash } from "node:crypto"
import type * as Executor from "../Executor.ts"
import * as CacheEvidence from "./CacheEvidence.ts"
import * as RecordStore from "./RecordStore.ts"
import { byCodeUnit } from "./Text.ts"

/**
 * What one lookup answered.
 *
 * @category models
 * @since 1.0.0
 */
export type Lookup = Exclude<Executor.TargetEvidence["lookup"], "none">

/**
 * What the plan said of one target.
 *
 * @category models
 * @since 1.0.0
 */
export interface Planned {
  readonly keyPreview: string
  readonly dependencies: ReadonlyArray<string>
  readonly cacheable: boolean
}

/**
 * One execution's evidence recorder.
 *
 * @category models
 * @since 1.0.0
 */
export interface Tap {
  /**
   * A lookup of `label` under `key` answered `lookup`; a hit passes the
   * output it replayed. `key` is the key actually passed to the cache: an
   * observed target's observed key, never its planned preview.
   */
  readonly lookedUp: (label: string, lookup: Lookup, key: string, output?: unknown) => void
  /** `label`'s green result was stored under `key` with `output`. */
  readonly stored: (label: string, key: string, output: unknown) => void
  /** A quarantine refused `label`'s publication under `key`: nothing was stored. */
  readonly publicationFenced: (label: string, key: string) => void
  /**
   * The evidence of a target as it settles: its report so far and its planned
   * node. A target whose rule reuses no result is `not_cacheable` whether or
   * not it was looked up. A target with no planned node predicted its own key.
   */
  readonly of: (
    report: Pick<Executor.TargetReport, "label" | "key" | "status">,
    planned: Planned | undefined
  ) => Executor.TargetEvidence
}

/**
 * JSON with every object's members in code-unit order, so equal values have
 * one text whatever order they were built in.
 *
 * @category digests
 * @since 1.0.0
 */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry
    const record = entry as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort(byCodeUnit)) sorted[key] = record[key]
    return sorted
  }) ?? "null"

/**
 * The SHA-256 of a value's canonical JSON.
 *
 * @category digests
 * @since 1.0.0
 */
export const digestOf = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex")

/**
 * The digest of the reads a stored output carries beside its result: the
 * dependency reads of a confined run, or the recorder and records of an
 * observed run. Undefined for an output that carries none.
 *
 * @category digests
 * @since 1.0.0
 */
export const witnessOf = (output: unknown): string | undefined => {
  const evidence = CacheEvidence.decode(output)
  if (evidence !== undefined) return digestOf({ kind: "reads", reads: evidence.reads })
  if (RecordStore.isSealed(output)) {
    return digestOf({ kind: "observed", recorder: output.recorder, records: output.records.map((r) => r.digest) })
  }
  return undefined
}

/**
 * A new tap. A reused target's digests are those of the output its hit
 * replayed; a fresh target's are those of the output its run stored. A hit
 * that was then refused, or a run that stored nothing, leaves none.
 *
 * @category constructors
 * @since 1.0.0
 */
export const make = (): Tap => {
  const lookups = new Map<string, Lookup>()
  const lookedUpKeys = new Map<string, string>()
  const replayed = new Map<string, unknown>()
  const storedOutputs = new Map<string, unknown>()
  const storedKeys = new Map<string, string>()
  const fenced = new Map<string, string>()
  return {
    lookedUp: (label, lookup, key, output) => {
      lookups.set(label, lookup)
      lookedUpKeys.set(label, key)
      if (lookup === "hit") replayed.set(label, output)
      else replayed.delete(label)
    },
    stored: (label, key, output) => {
      storedOutputs.set(label, output)
      storedKeys.set(label, key)
      fenced.delete(label)
    },
    publicationFenced: (label, key) => {
      fenced.set(label, key)
      storedOutputs.delete(label)
      storedKeys.delete(label)
    },
    of: ({ label, key, status }, planned) => {
      const outputs = status === "hit" ? replayed : status === "ran" ? storedOutputs : undefined
      const output = outputs?.has(label) === true ? { value: outputs.get(label) } : undefined
      const witness = output === undefined ? undefined : witnessOf(output.value)
      // The key the cache was actually asked under: the stored or fenced key
      // of a fresh run, else the looked-up key, else the one the report names.
      const used = (status === "ran" ? storedKeys.get(label) ?? fenced.get(label) : undefined) ??
        lookedUpKeys.get(label)
      return {
        plannedKey: planned?.keyPreview ?? key,
        dependencies: planned?.dependencies ?? [],
        lookup: planned?.cacheable === false ? "not_cacheable" : lookups.get(label) ?? "none",
        ...(used === undefined || used === key ? {} : { key: used }),
        ...(status === "ran" && fenced.has(label) ? { publicationFenced: true as const } : {}),
        ...(output === undefined ? {} : { outputDigest: digestOf(output.value) }),
        ...(witness === undefined ? {} : { witnessDigest: witness })
      }
    }
  }
}
