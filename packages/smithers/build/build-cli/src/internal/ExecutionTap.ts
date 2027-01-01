/**
 * Records, as an execution runs, what each target's cache lookup answered,
 * the digests of what it stored or replayed and every attempt it took, for
 * `TargetReport.evidence`.
 *
 * A tap is made only when an execution asks for evidence, so an ordinary run
 * pays for no digest.
 *
 * @since 1.0.0
 */

import * as ExecutionEvidence from "@smthrs/targets/ExecutionEvidence"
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
 * An attempt a target discarded before the one it settled with, such as a
 * confined run that failed before its declared run.
 *
 * @category models
 * @since 1.0.0
 */
export interface Discarded {
  readonly status: "failed" | "cancelled"
  readonly exitCode: number | null
  readonly durationMs: number
}

/**
 * What a tap says of one settled target: the report's evidence and each
 * attempt it took, in order, the last being the one it settled with.
 *
 * @category models
 * @since 1.0.0
 */
export type Evidence = Executor.TargetEvidence & {
  readonly attempts: ReadonlyArray<ExecutionEvidence.TargetAttempt>
}

/**
 * The nonzero process exit a failure carries, such as a failed command's
 * `ExecError`; `null` when it carries none.
 *
 * @category attempts
 * @since 1.0.0
 */
export const exitCodeOf = (failure: unknown): number | null =>
  typeof failure === "object" && failure !== null && "exitCode" in failure &&
    typeof failure.exitCode === "number" && Number.isInteger(failure.exitCode) && failure.exitCode !== 0
    ? failure.exitCode
    : null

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
  /** `label` discarded an attempt and ran again. */
  readonly discarded: (label: string, attempt: Discarded) => void
  /** `label`'s settling attempt failed with `exitCode`; an unknown exit never replaces a known one. */
  readonly exited: (label: string, exitCode: number | null) => void
  /**
   * The evidence of a target as it settles: its report so far and its planned
   * node. A target whose rule reuses no result is `not_cacheable` whether or
   * not it was looked up. A target with no planned node predicted its own key.
   * Its attempts are the ones it discarded, then the one its report settled:
   * a run that passed exited 0, a failure exited as it was told, and a reuse,
   * skip or cancellation ran no process.
   */
  readonly of: (
    report: Pick<Executor.TargetReport, "label" | "key" | "status" | "durationMs">,
    planned: Planned | undefined
  ) => Evidence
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
  const discards = new Map<string, Array<Discarded>>()
  const exits = new Map<string, number | null>()
  const attemptsOf = (
    { durationMs, label, status }: Pick<Executor.TargetReport, "label" | "status" | "durationMs">
  ): ReadonlyArray<ExecutionEvidence.TargetAttempt> => {
    const earlier = discards.get(label) ?? []
    const spent = earlier.reduce((total, attempt) => total + attempt.durationMs, 0)
    return [
      ...earlier.map((attempt, index) => ({ attempt: index + 1, ...attempt })),
      {
        attempt: earlier.length + 1,
        status: ExecutionEvidence.statusOf(status),
        exitCode: status === "ran" ? 0 : status === "failed" ? exits.get(label) ?? null : null,
        durationMs: Math.max(0, durationMs - spent)
      }
    ]
  }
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
    discarded: (label, attempt) => {
      discards.set(label, [...(discards.get(label) ?? []), attempt])
    },
    exited: (label, exitCode) => {
      // A failure reported again without its exit, such as rendered text, keeps the exit its process gave.
      if (exitCode !== null || !exits.has(label)) exits.set(label, exitCode)
    },
    of: ({ durationMs, key, label, status }, planned) => {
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
        ...(witness === undefined ? {} : { witnessDigest: witness }),
        attempts: attemptsOf({ label, status, durationMs })
      }
    }
  }
}
