/**
 * The ordered event log of one line: every event gets the next sequence number, is kept for 30 days, and is read
 * after a cursor. A cursor older than what is kept is expired, and the reader recovers from a fresh snapshot. A
 * client merging redelivered, duplicated or reordered events keeps one copy of each, in sequence order.
 *
 * @since 1.0.0
 */

import type { Event } from "../api/Wire.ts"
import { DAY_MS, isoTime } from "./Time.ts"

/**
 * How long events are kept.
 *
 * @category constants
 * @since 1.0.0
 */
export const RETENTION_MS = 30 * DAY_MS

/**
 * The log of one line.
 *
 * @category models
 * @since 1.0.0
 */
export interface EventLog {
  readonly seq: number
  /** Every event at or below this sequence number has been dropped. */
  readonly floor: number
  readonly events: ReadonlyArray<{ readonly event: Event; readonly atMs: number }>
}

/**
 * An empty log.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const emptyLog = (): EventLog => ({ seq: 0, floor: 0, events: [] })

/**
 * Where an event comes from.
 *
 * @category models
 * @since 1.0.0
 */
export interface EventSource {
  readonly repo: string
  readonly line: string
  readonly rev: number
  readonly epoch: number
}

/**
 * Append one event with the next sequence number.
 *
 * @category log
 * @since 1.0.0
 * @throws {never}
 */
export const append = (
  log: EventLog,
  source: EventSource,
  type: string,
  data: object,
  atMs: number
): { readonly log: EventLog; readonly event: Event } => {
  const seq = log.seq + 1
  const event: Event = { v: 1, id: `ev_${seq}`, ...source, seq, at: isoTime(atMs), type, data: data as Event["data"] }
  return { log: { ...log, seq, events: [...log.events, { event, atMs }] }, event }
}

/**
 * Drop events older than the retention window at `now`.
 *
 * @category log
 * @since 1.0.0
 * @throws {never}
 */
export const prune = (log: EventLog, now: number): EventLog => {
  const kept = log.events.filter((entry) => entry.atMs > now - RETENTION_MS)
  const dropped = log.events.length - kept.length
  return dropped === 0 ? log : { ...log, events: kept, floor: log.events[dropped - 1]!.event.seq }
}

/**
 * A page of events, or an expired cursor.
 *
 * @category models
 * @since 1.0.0
 */
export type Read =
  | {
    readonly ok: true
    readonly items: ReadonlyArray<Event>
    readonly next: number
    readonly more: boolean
  }
  | { readonly ok: false; readonly code: "expired"; readonly floor: number }

/**
 * Read up to `limit` events after `after`.
 *
 * @category log
 * @since 1.0.0
 * @throws {never}
 */
export const after = (log: EventLog, cursor: number, limit: number): Read => {
  if (cursor < log.floor) return { ok: false, code: "expired", floor: log.floor }
  const later = log.events.filter((entry) => entry.event.seq > cursor)
  const items = later.slice(0, limit).map((entry) => entry.event)
  return { ok: true, items, next: items.at(-1)?.seq ?? cursor, more: later.length > limit }
}

/**
 * Merge delivered events into a client's copy: one event per sequence number, in order.
 *
 * @category log
 * @since 1.0.0
 * @throws {never}
 */
export const merge = (known: ReadonlyArray<Event>, delivered: ReadonlyArray<Event>): ReadonlyArray<Event> => {
  const bySeq = new Map<number, Event>()
  for (const event of [...known, ...delivered]) if (!bySeq.has(event.seq)) bySeq.set(event.seq, event)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

/**
 * The highest sequence number a client has with no gap below it, starting from `from`.
 *
 * @category log
 * @since 1.0.0
 * @throws {never}
 */
export const contiguous = (events: ReadonlyArray<Event>, from: number): number => {
  let at = from
  for (const event of events) if (event.seq === at + 1) at = event.seq
  return at
}
