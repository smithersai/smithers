/**
 * The asynchronous interpreter of cache triage. Recording a lookup folds it
 * through the reducer at once; the demands it raises (quarantine, a fix
 * proposal, a recurrence question) run in a detached fiber, so commit
 * ingestion never waits on an agent or a cache backend.
 *
 * A quarantine is acknowledged only once every layer fenced it and the
 * partition opened its next generation. Until then it stays in the outbox,
 * and work that rests on the cache refuses to proceed: the durable cache step
 * fails the measurement whose lookups raised it or were read while one was
 * unacknowledged, and {@link requireQuarantined} gates a repair.
 *
 * A proposed fix is validated here, independently of the agent that made it:
 * its shape, structural equivalence, a perturbed-input negative control (each
 * input it drops is varied and the outputs must not move), cold parity and a
 * measured reuse gain. A fix that drops an input the target genuinely reads is
 * rejected even when one sample happened to agree.
 *
 * @since 1.0.0
 */

import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  Answer,
  CacheLookupRecord as LookupType,
  Demand,
  FixReply,
  Requested,
  Transition
} from "../chain/index.ts"
import { answer, CacheLookupRecord, canonicalDigest, compareText, decodeStrict } from "../chain/index.ts"
import { CacheAuthority, type CacheAuthorityShape, type Journal } from "../ports/index.ts"
import { acknowledge, applyEvent, commitStep, LineError, loadLine, pendingOf } from "./Line.ts"

/**
 * The demand kinds this interpreter answers.
 *
 * @category constants
 * @since 1.0.0
 */
export const CACHE_KINDS = ["quarantineCache", "proposeCacheFix", "judgeBenignRecurrence"] as const

/**
 * The host's identity when it answers for an unavailable agent.
 *
 * @category models
 * @since 1.0.0
 */
export interface CacheOptions {
  readonly issuer: string
}

const unavailableFix = { verdict: "unavailable", fix: null, validation: null } as const
const unavailableJudgment = { judgment: "unavailable", rationale: null, modelDigest: null } as const

const settleQuarantine = (
  lineage: string,
  request: Requested,
  demand: Extract<Demand, { readonly kind: "quarantineCache" }>,
  authority: CacheAuthorityShape
): Effect.Effect<ReadonlyArray<string>, LineError, Journal> =>
  Effect.gen(function*() {
    const quarantined = yield* Effect.result(authority.quarantine(request.key, demand))
    if (quarantined._tag === "Failure") {
      // The reads stay fenced in the line; the request stays pending until the backends confirm.
      const fact = `quarantine_pending:${quarantined.failure.reason}`
      const latest = yield* loadLine(lineage)
      yield* commitStep(latest, { state: latest, requests: [], facts: [fact] })
      return [fact]
    }
    yield* acknowledge(lineage, request.key)
    return [`quarantined:${demand.keys.length}`]
  })

const refused = (lineage: string, detail: string) => new LineError({ reason: "port", lineage, detail })

// Fails while any quarantine of the line is in its outbox.
const acknowledged = (lineage: string): Effect.Effect<void, LineError, Journal> =>
  Effect.flatMap(
    pendingOf(lineage, ["quarantineCache"]),
    (left) => left.length === 0 ? Effect.void : Effect.fail(refused(lineage, `quarantine_pending:${left.length}`))
  )

/**
 * Settle every pending quarantine of a line with the host's cache authority, when it has one, and fail while any
 * stays unacknowledged: no repair or verification proceeds on a cache a quarantine has not finished fencing.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const requireQuarantined = (lineage: string): Effect.Effect<void, LineError, Journal> =>
  Effect.gen(function*() {
    const pending = yield* pendingOf(lineage, ["quarantineCache"])
    if (pending.length === 0) return
    const authority = yield* Effect.serviceOption(CacheAuthority)
    if (Option.isSome(authority)) {
      for (const request of pending) {
        const demand = request.demand as Extract<Demand, { readonly kind: "quarantineCache" }>
        yield* settleQuarantine(lineage, request, demand, authority.value)
      }
    }
    yield* acknowledged(lineage)
  })

const settleOne = (
  lineage: string,
  request: Requested,
  options: CacheOptions
): Effect.Effect<ReadonlyArray<string>, LineError, Journal | CacheAuthority> =>
  Effect.gen(function*() {
    const authority = yield* CacheAuthority
    const demand = request.demand
    if (demand.kind === "quarantineCache") return yield* settleQuarantine(lineage, request, demand, authority)
    let transition: Transition
    if (demand.kind === "proposeCacheFix") {
      const reply = yield* Effect.orElseSucceed(
        authority.proposeFix(request.key, demand),
        () => answer(request.key, demand.scopeDigest, options.issuer, unavailableFix)
      )
      transition = yield* applyEvent(yield* loadLine(lineage), {
        tag: "CacheFixEvaluated",
        caseId: demand.caseId,
        reply
      })
    } else {
      const judged = demand as Extract<Demand, { readonly kind: "judgeBenignRecurrence" }>
      // An outage never silences: the recurrence stays visible and pending.
      const reply: Answer = yield* Effect.orElseSucceed(
        authority.judge(request.key, judged),
        () => answer(request.key, judged.scopeDigest, options.issuer, unavailableJudgment)
      )
      transition = yield* applyEvent(yield* loadLine(lineage), {
        tag: "CacheRecurrenceJudged",
        fingerprint: judged.fingerprint,
        reply
      })
    }
    yield* acknowledge(lineage, request.key)
    return transition.facts
  })

/**
 * Answer every pending cache demand of a line, oldest first.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const settleCache = (
  lineage: string,
  options: CacheOptions
): Effect.Effect<ReadonlyArray<string>, LineError, Journal | CacheAuthority> =>
  Effect.gen(function*() {
    const pending = yield* pendingOf(lineage, CACHE_KINDS)
    const facts: Array<string> = []
    for (const request of pending) facts.push(...(yield* settleOne(lineage, request, options)))
    return facts
  })

/**
 * Record one cache lookup now and answer the demands it raised in a detached fiber.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const recordLookup = (
  lineage: string,
  lookup: LookupType,
  options: CacheOptions
): Effect.Effect<
  { readonly transition: Transition; readonly settled: Fiber.Fiber<ReadonlyArray<string>, LineError> },
  LineError,
  Journal | CacheAuthority
> =>
  Effect.gen(function*() {
    const state = yield* loadLine(lineage)
    const transition = yield* applyEvent(state, { tag: "CacheLookupRecorded", lookup })
    const settled = yield* Effect.forkDetach(settleCache(lineage, options))
    return { transition, settled }
  })

/**
 * A bounded fix proposal: the inputs a target's key should stop reading. It can name no command and grant nothing.
 *
 * @category schemas
 * @since 1.0.0
 */
export const FixProposal = Schema.Struct({
  drop: Schema.Array(Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]{0,63}$/)))
    .check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  rationale: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))
})

/**
 * The decoded {@link FixProposal}.
 *
 * @category models
 * @since 1.0.0
 */
export type FixProposal = typeof FixProposal.Type

/**
 * Why a shadow execution produced no outputs.
 *
 * @category errors
 * @since 1.0.0
 */
export class ShadowError extends Data.TaggedError("ShadowError")<{ readonly reason: string }> {}

/**
 * One target in shadow: the inputs its key reads today and an execution of it under given inputs.
 *
 * @category models
 * @since 1.0.0
 */
export interface Shadow {
  readonly inputs: Readonly<Record<string, string>>
  /** Run the target in isolation under `inputs` and answer the digest of its outputs. */
  readonly run: (inputs: Readonly<Record<string, string>>) => Effect.Effect<string, ShadowError>
}

const decodeProposal = decodeStrict(FixProposal)

const without = (inputs: Readonly<Record<string, string>>, names: ReadonlyArray<string>) =>
  Object.fromEntries(Object.entries(inputs).filter(([name]) => !names.includes(name)))

const keyOf = (inputs: Readonly<Record<string, string>>): string =>
  canonicalDigest(Object.entries(inputs).sort(([a], [b]) => compareText(a, b)))

/**
 * How many perturbed values each dropped input is run under.
 *
 * @category constants
 * @since 1.0.0
 */
export const PERTURBATIONS = 2

/**
 * How many samples the reuse gain is measured over.
 *
 * @category constants
 * @since 1.0.0
 */
export const SAMPLES = 4

/**
 * Validate a proposed fix against its target in shadow and answer the reducer's fix reply.
 *
 * @category validation
 * @since 1.0.0
 * @throws {never}
 */
export const validateFix = (proposal: unknown, shadow: Shadow): Effect.Effect<FixReply> =>
  Effect.gen(function*() {
    const decoded = decodeProposal(proposal)
    if (!decoded.ok) return { verdict: "no_fix", fix: null, validation: null }
    const { drop } = decoded.value
    const fix = canonicalDigest(["cache-fix", decoded.value])
    const structural = new Set(drop).size === drop.length && drop.every((name) => name in shadow.inputs)
    if (!structural) {
      return {
        verdict: "proposed",
        fix,
        validation: { structural, perturbed: false, coldParity: false, reuseGainPpm: 0 }
      }
    }
    const runs = yield* Effect.result(Effect.gen(function*() {
      const baseline = yield* shadow.run(shadow.inputs)
      let perturbed = true
      for (const name of drop) {
        for (let k = 1; k <= PERTURBATIONS; k++) {
          const varied = { ...shadow.inputs, [name]: `${shadow.inputs[name]}-perturbed-${k}` }
          if ((yield* shadow.run(varied)) !== baseline) perturbed = false
        }
      }
      const coldParity = (yield* shadow.run(without(shadow.inputs, drop))) === baseline
      return { perturbed, coldParity }
    }))
    if (runs._tag === "Failure") return { verdict: "unavailable", fix: null, validation: null }
    // Samples that differ only in the dropped inputs, run in turn: each repeat of a key is a hit. Before the fix every
    // sample misses; after it every sample but the first hits.
    const samples = Array.from({ length: SAMPLES }, (_, k) => ({
      ...shadow.inputs,
      ...Object.fromEntries(drop.map((name) => [name, `sample-${k}`]))
    }))
    const hits = (keys: ReadonlyArray<string>) => keys.length - new Set(keys).size
    const gained = hits(samples.map((sample) => keyOf(without(sample, drop)))) - hits(samples.map(keyOf))
    return {
      verdict: "proposed",
      fix,
      validation: { structural, ...runs.success, reuseGainPpm: Math.round((gained / (SAMPLES - 1)) * 1_000_000) }
    }
  })

/**
 * The durable step answering a line's pending cache demands.
 *
 * @category flows
 * @since 1.0.0
 */
export const CacheStep = Action.make("ci/l1/CacheStep", {
  payload: { lineage: Schema.NonEmptyString, issuer: Schema.NonEmptyString, lookup: CacheLookupRecord },
  success: Schema.Array(Schema.String),
  error: Schema.String
})

/**
 * The durable flow recording one cache lookup and answering the triage it raises.
 *
 * @category flows
 * @since 1.0.0
 */
export const CacheFlow = Flow.make("ci/l1/cache", {
  description: "Record one cache lookup and answer the triage it raises.",
  modelInvocable: false,
  payload: { lineage: Schema.NonEmptyString, issuer: Schema.NonEmptyString, lookup: CacheLookupRecord },
  success: Schema.Array(Schema.String),
  error: Schema.String,
  body: Node.capture({}, (payload) => CacheStep.call(payload))
})

/**
 * Registers {@link CacheFlow} with the host's flow engine over the journal and cache authority ports.
 *
 * @category layers
 * @since 1.0.0
 */
export const layer = Interpreter.layerWithImplementations(
  CacheFlow,
  CacheStep.toLayer(({ issuer, lineage, lookup }) =>
    Effect.mapError(
      Effect.gen(function*() {
        const before = yield* pendingOf(lineage, ["quarantineCache"])
        const state = yield* loadLine(lineage)
        const recorded = yield* applyEvent(state, { tag: "CacheLookupRecorded", lookup })
        const facts = [...recorded.facts, ...(yield* settleCache(lineage, { issuer }))]
        // A lookup read while a quarantine was unacknowledged, or one that raised a quarantine, read what it now
        // fences: the measurement resting on it is refused, and the next one reads under the new generation.
        yield* acknowledged(lineage)
        const raised = recorded.requests.filter((request) => request.demand.kind === "quarantineCache").length
        if (before.length + raised > 0) return yield* refused(lineage, `quarantined_read:${before.length + raised}`)
        return facts
      }),
      (error) => `${error.reason}:${error.detail}`
    )
  )
)
