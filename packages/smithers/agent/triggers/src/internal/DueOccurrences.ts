/**
 * Which occurrences one scheduler tick owes a trigger.
 *
 * @since 1.0.0-rc.0
 */

import * as Effect from "effect/Effect"
import * as CatchUp from "../CatchUp.ts"
import * as Cron from "../Cron.ts"
import type { TriggerError } from "../TriggerError.ts"
import type { Registered } from "../TriggerStore.ts"

/**
 * The occurrences to claim, oldest first, and the watermark that stands once
 * every one of them has been dispatched.
 *
 * @private
 * @since 1.0.0-rc.0
 */
export interface Due {
  readonly occurrences: ReadonlyArray<number>
  readonly watermark: number
}

// A bound the declaration cannot honour is a statement about how much history
// to replay, not a reason to stop scheduling: the backlog beyond the bound is
// abandoned, loudly, and the current occurrence still fires.
const withinBound = (
  triggerId: string,
  owed: Effect.Effect<ReadonlyArray<Date>, TriggerError>
): Effect.Effect<ReadonlyArray<Date>, TriggerError> =>
  Effect.catch(owed, (error) =>
    error.code === "catch_up_bound_exceeded"
      ? Effect.as(
        Effect.annotateLogs(
          Effect.logWarning("A trigger abandoned catch-up work beyond its bound", error),
          { triggerId }
        ),
        [] as ReadonlyArray<Date>
      )
      : Effect.fail(error))

/**
 * The latest boundary of a trigger's cron at or before `now`.
 *
 * @private
 * @since 1.0.0-rc.18
 */
export const boundary = (trigger: Registered, now: number): Effect.Effect<number, TriggerError> =>
  Effect.gen(function*() {
    const cron = yield* Cron.parse(trigger.cron, trigger.timezone)
    return (yield* Cron.previousAtOrBefore(cron, new Date(now))).getTime()
  })

const atLeast = (cursor: number | undefined, floor: number | undefined): number | undefined =>
  floor === undefined ? cursor : Math.max(floor, cursor ?? floor)

/**
 * Computes what a trigger owes at `now`, given the watermark this process has
 * already dispatched through, or `undefined` on first sight of the trigger.
 * Under `catchUp: "none"` a boundary more than `staleAfter` milliseconds old
 * is history, not the present, and is skipped.
 *
 * The answer depends on nothing but its arguments. The watermark is the
 * caller's to keep: it only moves forward, and only past occurrences the
 * caller finished dispatching.
 *
 * @private
 * @since 1.0.0-rc.0
 */
export const compute = (
  trigger: Registered,
  now: number,
  observed: number | undefined,
  staleAfter: number
): Effect.Effect<Due, TriggerError> =>
  Effect.gen(function*() {
    const cron = yield* Cron.parse(trigger.cron, trigger.timezone)
    const current = (yield* Cron.previousAtOrBefore(cron, new Date(now))).getTime()
    // First sight of this trigger in this process starts from the last fire
    // the store recorded, or, for a trigger that has never fired, from its
    // registration. Registering a weekly trigger on a Sunday evening owes
    // nothing for the Monday six days gone, which is what `catchUp` says, but
    // the policy decides a boundary that passed after registration even when
    // this process started after it: starting from the process instead lost a
    // never-fired trigger's first boundary to every restart across it. Only a
    // row stored before registration was recorded starts from here.
    // An observed boundary can predate registration. Editing the cron must
    // not turn the interval before registration into catch-up work.
    const cursor = atLeast(observed, trigger.lastFiredAt ?? trigger.registeredAt)
    // A paused trigger owes no catch-up for its disabled interval. A failing
    // sibling may have held the shared tick watermark before the pause, and
    // a process can miss the whole pause between two polls.
    const since = atLeast(cursor, trigger.resumedAt)
    if (since === undefined || current <= since) {
      return { occurrences: [], watermark: Math.max(current, observed ?? current) }
    }
    // A restart and a stall in this process missed the same boundaries, so
    // both ask the policy about the same interval, the current boundary
    // included. The stalled poll used to leave the current boundary out, so
    // `one` fired two runs and a bound of 2 fired three where a restart fired
    // one.
    //
    // When only the boundary that just passed is due, nothing was missed: a
    // bound of zero has nothing to refuse, so it is read as one. Every other
    // bound is still validated and searched exactly as stated.
    // Only a zero bound needs the boundary before this one, so no other tick
    // pays for that search.
    const lone = trigger.maxCatchUp === 0 &&
      (yield* Cron.previousAtOrBefore(cron, new Date(current - 1))).getTime() <= since
    const bound = lone ? 1 : trigger.maxCatchUp
    const owed = yield* withinBound(
      trigger.id,
      CatchUp.occurrences(trigger.catchUp, bound, new Date(since), new Date(now), cron)
    )
    // Under `one` and `all` the current boundary is owed whatever the bound
    // did to the backlog. Under `none` it is owed only while it is still the
    // present: a restart a minute after the boundary fires it, a restart a
    // week after it does not.
    const occurrences = owed.map((occurrence) => occurrence.getTime())
    const present = trigger.catchUp !== "none" || now - current <= staleAfter
    if (present && occurrences.at(-1) !== current) occurrences.push(current)
    return { occurrences, watermark: current }
  })
