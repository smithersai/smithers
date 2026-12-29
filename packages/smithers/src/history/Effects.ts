/**
 * `smthrs runs effects`: which outside-world effects a run began, and what the
 * journal can prove about each one.
 *
 * It reads the engine's own journal, never the control plane's copy. A worker
 * that dies mid-write stops the copying too, so the copy can lack exactly the
 * record this command exists to show.
 *
 * @since 1.0.0
 */

import * as Dialect from "@smthrs/database/Dialect"
import { EventTypes } from "@smthrs/engine-store/EventTypes"
import { Journal } from "@smthrs/journal"
import type { Entry, RunId, Seq } from "@smthrs/journal/JournalEvent"
import { AttemptStore, Ownership, RunStore } from "@smthrs/run-store"
import { EffectBoundary } from "@smthrs/time-travel"
import { Effect, Layer, Option } from "effect"
import { SqlClient } from "effect/sql/SqlClient"
import { hostname } from "node:os"
import * as Presentation from "../cli/Presentation.ts"
import * as CliError from "../CliError.ts"
import * as RunListing from "../internal/RunListing.ts"
import * as History from "./History.ts"
import * as Verify from "./Verify.ts"

/**
 * What is known about one effect.
 *
 * - `ran`: its success is recorded.
 * - `unknown`: it began, and nothing recorded says how it ended.
 * - `running`: it began, and its worker is alive: its process exists here, or
 *   it renewed its lease from another host.
 * - `waiting`: it began and parked on a durable wait.
 *
 * @since 1.0.0
 * @category models
 */
export type Outcome = "ran" | "unknown" | "running" | "waiting"

/**
 * One effect the run began.
 *
 * @since 1.0.0
 * @category models
 */
export interface Item {
  readonly id: string
  readonly action: string
  readonly outcome: Outcome
  readonly tier: EffectBoundary.EffectTier
  readonly executionId: string
  readonly attempt?: number | undefined
  /** The action declares an idempotency key, so a resume may run it again. */
  readonly keyed: boolean
  /** A keyed action's `Action.CurrentInvocationKey`. The key it declared is not recorded. */
  readonly invocationKey?: string | undefined
  readonly startedAt: string
  readonly endedAt?: string | undefined
  /** The action was started again after a restart or a wait, so the destination may have been asked twice. */
  readonly repeated: boolean
  /** The later effect that ran under this effect's key, which settles the question. */
  readonly ranLaterAs?: string | undefined
  /** The run was later rewound to before this effect. It still happened. */
  readonly rewound: boolean
  /** What to do about it, when there is something to do. */
  readonly next?: string | undefined
}

/**
 * The whole answer for one run and every execution it spawned.
 *
 * @since 1.0.0
 * @category models
 */
export interface Report {
  readonly runId: string
  readonly status: RunStore.RunStatus
  /** `unknown` when a person has to check something; `partial` when old history was compacted away. */
  readonly verdict: "settled" | "unknown" | "active" | "partial"
  readonly counts: Readonly<Record<Outcome, number>>
  readonly effects: ReadonlyArray<Item>
  /** `sealed` claims that a step changes nothing outside. Nothing is recorded that could prove it. */
  readonly sealedSteps: { readonly started: number; readonly unfinished: number }
  /** Executions whose oldest records were compacted, so earlier effects may be missing here. */
  readonly compacted: ReadonlyArray<string>
  /** The run this one was forked from. Effects before the fork are in that run's report. */
  readonly forkedFrom?: string | undefined
}

const pageSize = 1_000

/**
 * Whether a record is a fork's copy of work its parent did. The store names
 * each copy after the run that received it, so this still holds after the
 * fork is rewound to before the point where it was cut.
 */
const inherited = (runId: string, eventId: string): boolean => eventId.startsWith(`fork:${runId}:`)

/** The records one execution left, from its oldest surviving one. */
const recordsOf = (runId: string) =>
  Effect.gen(function*() {
    const journal = yield* Journal.Journal
    const entries: Array<Entry> = []
    let after: Seq | undefined
    let compacted = false
    while (true) {
      const page = yield* journal.entries({
        runId: runId as RunId,
        eventTypes: [
          EffectBoundary.eventType,
          EventTypes.runDecision,
          EventTypes.attemptStarted,
          EventTypes.attemptFinished
        ],
        limit: pageSize,
        ...(after === undefined ? {} : { after })
      }).pipe(
        Effect.catch((error) =>
          !compacted && error.code === "compacted" && error.checkpointSeq !== undefined
            ? Effect.succeed({ resumeAfter: (error.checkpointSeq - 1) as Seq })
            : Effect.fail(error)
        )
      )
      if ("resumeAfter" in page) {
        compacted = true
        after = page.resumeAfter
        continue
      }
      entries.push(...page.entries)
      const last = page.entries.at(-1)
      if (!page.hasMore || last === undefined) break
      after = last.seq
    }
    return { entries: entries.filter((entry) => !inherited(runId, entry.eventId)), compacted }
  })

const parsed = (json: string): Effect.Effect<unknown, CliError.Refused> =>
  Effect.try({
    try: () => JSON.parse(json) as unknown,
    catch: () =>
      new CliError.Refused({ fault: "bug", code: "history_corrupt", message: "A rewound record is not valid JSON." })
  })

/**
 * The effects a rewind moved out of the journal. A rewind takes a run back; it
 * does not unsend an email, so these still count as effects that ran. Each
 * generation is read alone, because a rewound run reuses its sequence numbers.
 */
const rewoundOf = (runId: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient
    const rows = yield* sql<{
      generation: number
      seq: number
      event_id: string
      emitted_at_ms: number
      event_type: string
      payload_json: string
    }>`
      SELECT generation, seq, event_id, emitted_at_ms, event_type, payload_json FROM flows_time_travel_archive
      WHERE run_id = ${runId} AND event_type IN (${EffectBoundary.eventType}, ${EventTypes.runDecision})
      ORDER BY generation, seq`
    const generations = new Map<number, Array<Entry>>()
    for (const row of rows) {
      if (inherited(runId, row.event_id)) continue
      const generation = generations.get(Number(row.generation)) ?? []
      generation.push({
        runId,
        seq: Number(row.seq),
        eventId: row.event_id,
        emittedAtMs: Number(row.emitted_at_ms),
        eventType: row.event_type,
        payload: yield* parsed(row.payload_json)
      } as unknown as Entry)
      generations.set(Number(row.generation), generation)
    }
    return (yield* Effect.forEach([...generations.values()], EffectBoundary.crossings)).flat()
  })

const attemptOf = (entry: Entry): { readonly key: string; readonly tier: unknown } | undefined => {
  const payload = entry.payload as Readonly<Record<"stepKeyDigest" | "attempt" | "tier", unknown>> | null
  return typeof payload?.stepKeyDigest === "string"
    ? { key: `${payload.stepKeyDigest}:${String(payload.attempt)}`, tier: payload.tier }
    : undefined
}

/** Counts the sealed attempts that started, and those with no finish record. */
const sealedOf = (entries: ReadonlyArray<Entry>) => {
  const started = new Set<string>()
  const finished = new Set<string>()
  for (const entry of entries) {
    const attempt = attemptOf(entry)
    if (attempt === undefined) continue
    if (entry.eventType === EventTypes.attemptFinished) finished.add(attempt.key)
    else if (entry.eventType === EventTypes.attemptStarted && attempt.tier === "sealed") started.add(attempt.key)
  }
  return { started: started.size, unfinished: [...started].filter((key) => !finished.has(key)).length }
}

/** An engine effect's id is `runId:stepKeyDigest:attempt`, and the run id may hold colons. */
const parked = (crossing: EffectBoundary.Crossing) =>
  Effect.gen(function*() {
    const [stepKeyDigest, attempt] = crossing.id.slice(crossing.runId.length + 1).split(":")
    if (stepKeyDigest === undefined || !/^\d+$/.test(attempt ?? "")) return false
    const row = yield* (yield* AttemptStore.AttemptStore).get({
      runId: crossing.runId,
      stepKeyDigest,
      attempt: Number(attempt)
    })
    const meta = Option.getOrUndefined(row)?.meta as { readonly effectCrossing?: unknown } | null | undefined
    return meta?.effectCrossing === "parked"
  })

const leaseLive = Ownership.leaseLiveness()

const outcomeOf = (crossing: EffectBoundary.Crossing, row: RunStore.RunRow, now: number) =>
  Effect.gen(function*() {
    if (crossing.outcome !== "open") return crossing.outcome
    if (RunStore.isTerminalRunStatus(row.status)) return "unknown" as const
    if (yield* parked(crossing)) return "waiting" as const
    if (row.owner === null) return "unknown" as const
    // Only this host's processes can be looked up. Any other owner, such as a
    // runner, is as alive as its lease: judged by the pid alone, a killed one
    // would read as running for good.
    const alive = row.owner.hostId === hostname()
      ? !(yield* RunListing.ownerExited(JSON.stringify(row.owner), now))
      : yield* leaseLive(row.owner, { claimant: row.owner, heartbeatAtMs: row.heartbeatAtMs, nowMs: now })
    return alive ? "running" as const : "unknown" as const
  })

const nextOf = (crossing: EffectBoundary.Crossing, outcome: Outcome): string | undefined => {
  if (outcome !== "unknown" || crossing.ranLaterAs !== undefined) return undefined
  if (crossing.tier !== "irreversible") return "Running it again restores its files first."
  return crossing.idempotencyKey === undefined
    ? "Check the destination. Smithers will not run it again, because it has no idempotency key."
    : "Check the destination. A resume runs it again, which is safe only while the destination honors its key."
}

/** Whether a person has to look at the destination before this run can be trusted. */
const needsCheck = (item: Item): boolean =>
  item.outcome === "unknown" && item.tier === "irreversible" && item.ranLaterAs === undefined

/**
 * Reads the effects of `runId` and of every execution it spawned. Read-only:
 * it opens the store read-only and starts nothing.
 *
 * @since 1.0.0
 * @category constructors
 */
export const read = (root: string, runId: string, signal?: AbortSignal): Promise<Report> =>
  History.runEffect(
    Effect.gen(function*() {
      const runs = yield* RunStore.RunStore
      const now = Date.now()
      const effects: Array<Item> = []
      const compacted: Array<string> = []
      const sealedSteps = { started: 0, unfinished: 0 }
      let unfinished = false
      const root = yield* runs.get(runId).pipe(
        Effect.catch((error) =>
          Effect.fail(
            error.code === "not_found_row"
              ? new CliError.Refused({ fault: "user", code: "run_not_found", message: `Unknown run ${runId}` })
              : error
          )
        )
      )
      const sql = yield* SqlClient
      const tables = new Set((yield* Dialect.tables(sql)).map((table) => table.name))
      // A fork is stored under its parent, but the parent did not start its work.
      const forks = tables.has("flows_time_travel_edges")
        ? yield* sql<{ run_id: string; parent_id: string }>`
          SELECT child_run_id AS run_id, parent_run_id AS parent_id FROM flows_time_travel_edges WHERE kind = 'fork'`
        : []
      const forkedFrom = forks.find((fork) => fork.run_id === runId)?.parent_id
      for (const executionId of yield* Verify.tree(runId, new Set(forks.map((fork) => fork.run_id)))) {
        const row = executionId === runId ? root : yield* runs.get(executionId)
        // A detached child outlives its parent, so the root alone cannot say the work is over.
        if (!RunStore.isTerminalRunStatus(row.status)) unfinished = true
        const records = yield* recordsOf(executionId)
        if (records.compacted) compacted.push(executionId)
        const sealed = sealedOf(records.entries)
        sealedSteps.started += sealed.started
        sealedSteps.unfinished += sealed.unfinished
        const live = yield* EffectBoundary.crossings(records.entries)
        const rewound = tables.has("flows_time_travel_archive") ? yield* rewoundOf(executionId) : []
        for (const crossing of [...rewound, ...live]) {
          const past = rewound.includes(crossing)
          // Nothing runs behind a rewind, so an unfinished one there is lost, not in flight.
          const outcome = past
            ? crossing.outcome === "ran" ? "ran" as const : "unknown" as const
            : yield* outcomeOf(crossing, row, now)
          const next = nextOf(crossing, outcome)
          effects.push({
            id: crossing.id,
            action: crossing.kind,
            outcome,
            tier: crossing.tier,
            executionId,
            ...(crossing.attempt === undefined ? {} : { attempt: crossing.attempt }),
            keyed: crossing.idempotencyKey !== undefined,
            ...(crossing.idempotencyKey === undefined ? {} : { invocationKey: crossing.idempotencyKey }),
            startedAt: new Date(crossing.startedAtMs).toISOString(),
            ...(crossing.endedAtMs === undefined ? {} : { endedAt: new Date(crossing.endedAtMs).toISOString() }),
            repeated: crossing.repeated,
            rewound: past,
            ...(crossing.ranLaterAs === undefined ? {} : { ranLaterAs: crossing.ranLaterAs }),
            ...(next === undefined ? {} : { next })
          })
        }
      }
      effects.sort((left, right) => left.startedAt < right.startedAt ? -1 : left.startedAt > right.startedAt ? 1 : 0)
      const counts = { ran: 0, unknown: 0, running: 0, waiting: 0 }
      for (const item of effects) counts[item.outcome]++
      const verdict = effects.some(needsCheck)
        ? "unknown" as const
        : counts.running + counts.waiting > 0 || unfinished
        ? "active" as const
        : compacted.length > 0
        ? "partial" as const
        : "settled" as const
      return {
        runId,
        status: root.status,
        verdict,
        counts,
        effects,
        sealedSteps,
        compacted,
        ...(forkedFrom === undefined ? {} : { forkedFrom })
      }
    }).pipe(
      Effect.provide(AttemptStore.layer.pipe(Layer.provideMerge(History.readStorage(root)))),
      Effect.scoped
    ),
    signal
  )

const shownLimit = 40

const count = (total: number, noun: string): string => `${total} ${noun}${total === 1 ? "" : "s"}`

const line = (item: Item, width: number): string => {
  const { clean } = Presentation
  const facts = [
    `${item.startedAt.slice(0, 19).replace("T", " ")} UTC`,
    ...(item.tier === "compensable" ? ["workspace files"] : []),
    ...(item.attempt !== undefined && item.attempt > 1 ? [`attempt ${item.attempt}`] : []),
    ...(item.keyed ? ["keyed"] : []),
    ...(item.repeated ? ["started more than once"] : []),
    ...(item.rewound ? ["before a rewind"] : []),
    ...(item.ranLaterAs === undefined ? [] : ["a later attempt with this key ran"])
  ]
  return `${item.outcome.padEnd(8)}${clean(item.action).padEnd(width)}  ${facts.join(" · ")}` +
    (item.next === undefined ? "" : `\n${" ".repeat(8)}${item.next}`)
}

const settled = (effects: ReadonlyArray<Item>): string => {
  if (effects.length === 0) return "The run recorded no effect outside Smithers."
  if (effects.some((item) => item.outcome !== "ran" && item.ranLaterAs === undefined)) {
    return "No outside write needs a check, but a change to workspace files was interrupted."
  }
  const again =
    effects.filter((item) => item.tier === "irreversible" && (item.repeated || item.ranLaterAs !== undefined)).length
  return again === 0
    ? "Every recorded effect is accounted for."
    : `Every recorded effect ran. ${count(again, "effect")} started more than once, so a destination that does ` +
      "not honor its key can hold a duplicate."
}

const summary = (report: Report): string => {
  switch (report.verdict) {
    case "unknown": {
      const total = report.effects.filter(needsCheck).length
      return `${count(total, "effect")} may or may not have happened. Check before you start this work again.`
    }
    case "active":
      return "The run or a child it started has not finished, so more effects can follow."
    case "partial":
      return "Older history was compacted, so earlier effects can be missing."
    case "settled":
      return settled(report.effects)
  }
}

/**
 * The report as a person reads it: what needs checking first, then the rest
 * in the order it began.
 *
 * @since 1.0.0
 * @category formatting
 */
export const render = (report: Report): string => {
  const ordered = [...report.effects.filter(needsCheck), ...report.effects.filter((item) => !needsCheck(item))]
  const shown = ordered.slice(0, shownLimit)
  const width = Math.min(48, Math.max(0, ...shown.map((item) => Presentation.clean(item.action).length)))
  const { sealedSteps } = report
  return [
    `${Presentation.clean(report.runId)} · ${report.status}`,
    summary(report),
    ...(shown.length === 0 ? [] : ["", ...shown.map((item) => line(item, width))]),
    ...(ordered.length > shown.length ? [`${ordered.length - shown.length} more; use --json`] : []),
    ...(sealedSteps.started === 0 ? [] : [
      "",
      `${count(sealedSteps.started, "sealed step")} also started` +
      (sealedSteps.unfinished === 0 ? "" : ` (${sealedSteps.unfinished} did not finish)`) +
      ". Smithers records no effect for a sealed step, so a write inside one is not listed."
    ]),
    ...(report.verdict !== "partial" && report.compacted.length > 0
      ? ["Older history was compacted, so earlier effects can be missing."]
      : []),
    ...(report.forkedFrom === undefined ? [] : [
      `Forked from ${Presentation.clean(report.forkedFrom)}. For the effects before the fork, use ` +
      `smthrs runs effects ${Presentation.clean(report.forkedFrom)}`
    ])
  ].join("\n")
}
