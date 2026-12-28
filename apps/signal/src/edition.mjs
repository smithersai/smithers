/**
 * An edition is a pure function of the record: ledger entries, snapshots and a window.
 * Nothing here reads a clock, so `signal verify` can rebuild any edition byte for byte.
 */
import { parseSource } from "./feed.mjs"
import { diffText, sha256, wrapped } from "./text.mjs"

const DAY = 86_400_000
export const LOOKBACK_DAYS = 7
/** Raise this when the same record would give a different edition. `verify` then says so instead of failing. */
export const VERSION = 2
const QUOTE = 420
const DIFF = 900

/** A verbatim, contiguous passage from the first line that says something, cut at a line, sentence or word. */
export const passage = (whole, limit = QUOTE) => {
  const lines = whole.split("\n")
  let first = lines.findIndex((line) => line.split(" ").length > 4 || /[.!?:]$/.test(line) && line.split(" ").length > 2)
  while (first > 0 && wrapped(lines[first - 1], lines[first])) first--
  const text = first > 0 && first < 4 ? lines.slice(first).join("\n") : whole
  if (text.length <= limit) return text
  const slice = text.slice(0, limit)
  const cuts = [slice.lastIndexOf("\n"), slice.lastIndexOf(". ") + 1, slice.lastIndexOf(" ")]
  const cut = cuts.find((at) => at > limit / 2) ?? limit
  return slice.slice(0, cut).replace(/[\ud800-\udbff]$/, "").trimEnd()
}

/** Keeps changed runs and a little of what surrounds them. `cut` marks unchanged text left out. */
export const excerpt = (parts, limit = DIFF) => {
  const out = []
  let used = 0
  for (const [index, part] of parts.entries()) {
    if (part.op === "same") {
      const before = index > 0 ? part.text.slice(0, 60) : ""
      const after = index < parts.length - 1 ? part.text.slice(-60) : ""
      if (part.text.length <= 140) out.push(part)
      else {
        if (before !== "") out.push({ op: "same", text: before })
        out.push({ op: "cut", text: "" })
        if (after !== "") out.push({ op: "same", text: after })
      }
      continue
    }
    if (used >= limit) {
      out.push({ op: "cut", text: "" })
      break
    }
    const text = part.text.slice(0, limit - used)
    used += text.length
    out.push({ op: part.op, text })
    if (text.length < part.text.length) {
      out.push({ op: "cut", text: "" })
      break
    }
  }
  return out
}

/** GitHub's release feed gives only an update time, so an item says which of the two dates it carries. */
const dateOf = (item) => item.published ?? item.updated
/** Short name of an item's key. The ledger lists the keys each look saw first, so old snapshots need no second reading. */
export const keyId = (key) => sha256(key).slice(0, 16)
/** An item with no identifier of its own has several names, and one of them may serve as its key in another look. */
const namesOf = (item) => item.names ?? [item.key]
export const idsOf = (item) => namesOf(item).map(keyId)
/** Finds items by any of their names. */
const byName = (items) => {
  const map = new Map(items.flatMap((item) => namesOf(item).map((name) => [name, item])))
  return (item) => map.get(namesOf(item).find((name) => map.has(name)))
}

/** The ledger holds looks and the seals of published editions. */
export const isLook = (record) => record.source !== undefined
const good = (look) => look.status !== "failed"
const content = (item) => `${item.title}\n${item.text}`

/**
 * Items the publisher took out, as opposed to items that aged off the end of a feed of fixed length. An item counts
 * only when something listed below it is still there. Order decides what is below: newest first unless the dates say
 * otherwise. Two cases prove nothing: an item older than all that remain, which may have been pinned, and a list whose
 * dates give no order, unless something remains on both sides.
 */
const removed = (last, after) => {
  const time = (item) => Date.parse(dateOf(item) ?? "")
  let rising = 0
  for (let i = 1; i < last.length; i++) rising += Math.sign(time(last[i]) - time(last[i - 1])) || 0
  const list = rising > 0 ? last.toReversed() : last
  const stays = (item) => after(item) !== undefined
  const first = list.findIndex(stays)
  const deepest = list.findLastIndex(stays)
  const oldest = list.reduce((min, item) => stays(item) && time(item) < min ? time(item) : min, Infinity)
  return list.filter((item, index) =>
    !stays(item) && index < deepest && (rising === 0 || Number.isNaN(time(item)) ? index > first : !(time(item) < oldest)))
}

/**
 * What differs between two successful looks at one source. `known` holds the ID of every key seen before `next`, and
 * `gone` those reported removed. A known item that was absent without a report aged off a list that has since grown.
 */
export const compare = (last, next, known, gone = new Set()) => {
  if (last === undefined) return { reset: false, gap: false, changes: [] }
  const before = byName(last)
  const after = byName(next)
  const seen = (item) => idsOf(item).some((id) => known.has(id))
  const kept = last.filter((item) => after(item) !== undefined)
  // Nothing in common means the source changed shape or moved. That supports no claim about any single item.
  // The exception is a busy feed that turned over completely: every item is new and dated after all the old ones.
  // Those are real additions, and others may have come and gone unseen, so the source is marked as having a gap.
  if (kept.length === 0 && (last.length > 1 || (last.length > 0 && next.length === 0))) {
    const newest = last.reduce((max, item) => Math.max(max, Date.parse(dateOf(item) ?? "")), 0)
    const later = next.length > 0 && next.every((item) => !seen(item) && Date.parse(dateOf(item) ?? "") >= newest)
    return later ? { reset: false, gap: true, changes: next.map((item) => ({ kind: "added", item })) } : { reset: true, gap: false, changes: [] }
  }
  const changes = []
  for (const item of next) {
    const old = before(item)
    if (old === undefined && idsOf(item).some((id) => gone.has(id))) changes.push({ kind: "restored", item })
    else if (old === undefined && !seen(item)) changes.push({ kind: "added", item })
    else if (old !== undefined && content(old) !== content(item)) changes.push({ kind: "edited", item, old })
  }
  for (const item of removed(last, after)) changes.push({ kind: "removed", item, old: item })
  return { reset: false, gap: false, changes }
}

/** The IDs still reported removed after a comparison. A replaced list ends every such report. */
export const goneAfter = (gone, { reset, changes }) => {
  const next = new Set(reset ? [] : gone)
  for (const { kind, item } of changes) for (const id of idsOf(item)) kind === "removed" ? next.add(id) : next.delete(id)
  return next
}

/**
 * What one window did to one item, from its first and last events. Undone changes are no news. `recent` is the
 * first-edition listing, which stands when nothing else happened.
 */
const settle = ({ events, recent }) => {
  if (events.length === 0) return recent
  const first = events[0]
  const last = events.at(-1)
  const had = first.kind === "edited" || first.kind === "removed"
  const has = last.kind !== "removed"
  if (had && has) {
    return content(first.old) === content(last.item) ? recent : { ...last, kind: "edited", old: first.old, since: first.since, before: first.before }
  }
  if (has) return { ...last, kind: first.kind, old: undefined, since: first.since, before: first.before }
  return had ? last : { ...last, brief: true, since: first.since }
}

const order = { edited: 0, removed: 1, restored: 2, added: 3, dated: 4 }

/**
 * Builds the edition that covers ledger records after index `from` up to and including `to`.
 * `from` is -1 for the first edition.
 */
export const derive = ({ records, from, to, snapshot, id }) => {
  const window = records.slice(from + 1, to + 1).filter(isLook)
  if (window.length === 0) throw new Error("no looks since the last edition")
  // The latest run knows the watch list's present order. Sources it no longer reads come after.
  const newest = window.filter((look) => look.at === window.at(-1).at)
  const ids = [...new Set([...newest, ...window].map((look) => look.source.id))]
  const cache = new Map()
  const read = (look) => {
    const key = `${look.snapshot} ${look.source.kind} ${look.source.url}`
    if (!cache.has(key)) cache.set(key, parseSource(look.source, snapshot(look.snapshot)))
    return cache.get(key)
  }
  const entries = []
  const coverage = []
  for (const sourceId of ids) {
    const looks = records.slice(0, to + 1).map((look, index) => ({ look, index })).filter(({ look }) => look.source?.id === sourceId)
    const { source } = looks.at(-1).look
    // A source that now points somewhere else starts a new record. Its old address says nothing about its new one.
    const current = looks.filter(({ look }) => look.source.url === source.url && look.source.kind === source.kind)
    const known = new Set()
    let gone = new Set()
    const pending = new Map()
    let last
    let lastAt = null
    let lastSnapshot = null
    // Before the window only the final good look is parsed. Its successor is compared with it.
    const base = current.findLast(({ look, index }) => index <= from && good(look))?.index
    let failures = 0
    let error = null
    let reset = false
    let gap = false
    for (const { look, index } of current) {
      if (!good(look)) {
        failures++
        error = look.error
        continue
      }
      failures = 0
      error = null
      if (index < (base ?? 0)) {
        for (const id of look.fresh ?? []) known.add(id)
        gone = new Set(look.gone ?? gone)
        continue
      }
      const items = read(look)
      if (index > from) {
        if (last === undefined) {
          const floor = Date.parse(look.at) - LOOKBACK_DAYS * DAY
          for (const item of items) {
            const time = Date.parse(dateOf(item) ?? "")
            if (time >= floor && time <= Date.parse(look.at) + DAY) {
              pending.set(item.key, { events: [], recent: { kind: "dated", item, since: null, at: look.at, snapshot: look.snapshot, before: null } })
            }
          }
        } else if (items !== last) {
          const result = compare(last, items, known, gone)
          gone = goneAfter(gone, result)
          reset ||= result.reset
          gap ||= result.gap
          for (const change of result.changes) {
            if (!pending.has(change.item.key)) pending.set(change.item.key, { events: [] })
            pending.get(change.item.key).events.push({ ...change, since: lastAt, at: look.at, snapshot: look.snapshot, before: lastSnapshot })
          }
        }
      }
      for (const id of look.fresh ?? []) known.add(id)
      if (index <= from) gone = new Set(look.gone ?? gone)
      last = items
      lastSnapshot = look.snapshot
      lastAt = look.at
    }
    for (const [key, item] of pending) {
      const change = settle(item)
      if (change !== undefined) entries.push(entry(source, key, change))
    }
    const here = current.filter(({ index }) => index > from).map(({ look }) => look)
    coverage.push({
      id: source.id, name: source.name, url: source.url, role: source.role,
      looks: here.length, seen: here.filter(good).length, last: lastAt, failures, error, reset, gap,
      started: current.find(({ look }) => good(look))?.look.at ?? null,
      // Set only when another site answered for this address.
      ...(here.findLast(good)?.answered === undefined ? {} : { answered: here.findLast(good).answered })
    })
  }
  // Within a kind, the watch list's own order decides what comes first, then the date, then the publisher's order.
  entries.sort((a, b) =>
    order[a.kind] - order[b.kind] || ids.indexOf(a.source) - ids.indexOf(b.source) || (b.dated ?? b.seen).localeCompare(a.dated ?? a.seen))
  return {
    version: VERSION,
    id,
    date: window.at(-1).at.slice(0, 10),
    window: { start: from === -1 ? null : records[from].at, end: window.at(-1).at },
    record: { from: from === -1 ? null : records[from].id, to: records[to].id },
    entries: entries.filter((e) => e.role === "publisher"),
    pointers: entries.filter((e) => e.role === "pointer" && (e.kind === "added" || e.kind === "dated")),
    coverage: coverage.sort((a, b) => b.failures - a.failures || a.name.localeCompare(b.name))
  }
}

const entry = (source, key, { kind, item, old, since, at, snapshot, before, brief }) => {
  const dated = dateOf(item)
  const quote = passage(item.text || item.title)
  return {
    id: sha256(JSON.stringify([source.id, key, kind, at])).slice(0, 10),
    kind,
    key,
    source: source.id,
    publisher: source.name,
    role: source.role,
    title: item.title || item.key,
    url: item.url ?? source.url,
    dated,
    datedBy: dated === null ? null : item.published === null ? "updated" : "published",
    // The publisher dated it well before our previous look, which did not list it.
    late: kind === "added" && dated !== null && since !== null && Date.parse(dated) < Date.parse(since) - DAY,
    brief: brief === true,
    since,
    seen: at,
    quote,
    // The item says more after the quote.
    cut: !(item.text || item.title).endsWith(quote),
    diff: kind === "edited" ? excerpt(diffText(content(old), content(item))) : null,
    // The bytes the quote comes from. A removed item is quoted from the look that still listed it.
    snapshot: kind === "removed" ? before : snapshot,
    other: kind === "removed" ? snapshot : kind === "edited" ? before : null
  }
}
