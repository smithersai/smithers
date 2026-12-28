/** Failed checks and review findings become pending repository notes. Only
 * notes a person accepts (`memory notes status <id> accepted`) reach planning.
 */
import * as MemoryMine from "@smthrs/agent/MemoryMine"
import * as Digest from "@smthrs/core/Digest"
import { Effect, Schema } from "effect"
import * as MemoryStore from "../../../packages/smithers/agent/memory/src/MemoryStore.ts"
import type { Finding, Plan, Receipt, Result } from "./schema.ts"

/** The control database is per repository, so one fixed namespace is the repository's. */
export const namespace = { kind: "flow", id: "coding" } as const
export const maxLearnings = 20
const maxFindings = 20, maxMessage = 1_000

export const Learning = Schema.Struct({ id: Schema.NonEmptyString, text: Schema.NonEmptyString })
export type Learning = typeof Learning.Type

const clip = (text: string, limit: number) => text.length <= limit ? text : `${text.slice(0, limit - 1)}…`

const phase = (receipt: Receipt) => receipt.tier === "slow" ? "review" : "check"
const checkSignature = (receipt: Receipt) => `check:${MemoryMine.normalize(receipt.checkId)}@${phase(receipt)}`
const findingSignature = (finding: Finding) => `review:${Digest.digest(MemoryMine.normalize(finding.message))}`
const failedReceipts = (result: Result) =>
  result.changes.flatMap((change) => change.receipts)
    .filter((receipt) => receipt.status === "failed" && receipt.fault !== "infra")

/** Failure identities exclude run, round and commit; those remain provenance. */
export const failureSignatures = (result: Result): ReadonlyArray<string> =>
  [
    ...new Set([...failedReceipts(result).map(checkSignature), ...result.findings.map(findingSignature)])
  ].sort()

/**
 * One pending note per failure pattern; replay and later runs reuse its
 * identity. A note says only what failed under its own pattern, so accepting
 * one never spends planning memory on the round's other failures.
 */
export const learningNotes = (plan: Plan, executionId: string, round: number, result: Result) => {
  if (result.status !== "changes-requested") return []
  const signatures = failureSignatures(result)
  if (signatures.length === 0) return []
  const lines = new Map<string, Array<string>>()
  const add = (id: string, line: string) => {
    const own = lines.get(id) ?? []
    if (own.length < maxFindings) lines.set(id, [...own, line])
  }
  const described = (finding: Finding) => {
    const change = plan.changes.find((change) => change.id === finding.owner)
    return `- ${change?.title ?? finding.owner}: ${clip(finding.message, maxMessage)}`
  }
  for (const receipt of failedReceipts(result)) {
    const id = checkSignature(receipt)
    add(
      id,
      `- ${receipt.checkId}@${phase(receipt)}: ${clip(MemoryMine.sentences(receipt.evidence).join(" "), maxMessage)}`
    )
    // What the check itself reported belongs to its note.
    for (const finding of receipt.findings) add(id, described(finding))
  }
  for (const finding of result.findings) add(findingSignature(finding), described(finding))
  return signatures.slice(0, maxFindings).map((id) => ({
    namespace,
    id,
    text: [`Request: ${clip(plan.prompt, 500)}`, ...lines.get(id) ?? []].join("\n"),
    tags: [],
    provenance: { runId: executionId, iteration: round },
    status: "pending" as const
  }))
}

/** Retained single-note reader; recording writes every distinct failure pattern. */
export const learningNote = (plan: Plan, executionId: string, round: number, result: Result) =>
  learningNotes(plan, executionId, round, result)[0]

/** Writes the round's pending note. A store failure is logged; it never blocks the correction. */
export const recordLearning = (plan: Plan, executionId: string, round: number, result: Result | null) =>
  Effect.gen(function*() {
    const notes = result === null ? [] : learningNotes(plan, executionId, round, result)
    if (notes.length === 0) return
    const store = yield* MemoryStore.MemoryStore
    // Notes are append-only: do not overwrite provenance or resurrect a rejected note.
    for (const note of notes) {
      yield* Effect.gen(function*() {
        if (yield* store.getNote({ namespace: note.namespace, id: note.id })) return
        yield* store.putNote(note)
      }).pipe(
        Effect.catch((error) => Effect.logWarning("Coding learning note was not recorded", { id: note.id, error }))
      )
    }
  })

/** The bank label the notes carry in a run's opening memory: the CLI's `--namespace` spelling. */
export const bank = `${namespace.kind}:${namespace.id}`

/**
 * Accepted notes as opening memory rows, keyed by note id. They reach a
 * planning step only as its opening memory, so a judged step's relevance
 * reading withholds the ones Jev is confident the request does not need and
 * journals which it kept (`memory notes get <id>` shows one).
 */
export const learningRows = (learnings: ReadonlyArray<Learning>) =>
  learnings.map((learning) => ({ origin: "recall" as const, bank, key: learning.id, text: learning.text }))

/** The newest accepted, unsuperseded notes, oldest first. */
export const acceptedLearnings = Effect.gen(function*() {
  const store = yield* MemoryStore.MemoryStore
  const notes = yield* store.listNotes({ namespace, status: "accepted" })
  return notes.slice(-maxLearnings).map((note): Learning => ({ id: note.id, text: note.text }))
})
