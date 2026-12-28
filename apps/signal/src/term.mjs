/** The terminal edition. Everything from a source is stripped of control characters before printing. */
const clean = (text) => String(text).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")

export const LABEL = { edited: "Edited", removed: "Removed", restored: "Back", added: "New", dated: "Recent" }
export const when = (iso) => iso === null ? "undated" : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`

/** One plain sentence saying exactly what the record supports. */
export const claim = (entry) => {
  const p = entry.publisher
  if (entry.kind === "edited") return `${p} changed this between ${when(entry.since)} and ${when(entry.seen)} UTC.`
  if (entry.kind === "removed") {
    return entry.brief
      ? `${p} listed this and then stopped, both between ${when(entry.since)} and ${when(entry.seen)} UTC.`
      : `${p} listed this at ${when(entry.since)} UTC and no longer did at ${when(entry.seen)} UTC.`
  }
  if (entry.kind === "restored") return `${p} lists this again as of ${when(entry.seen)} UTC.`
  const dated = entry.dated === null ? "gives no date for this" : `${entry.datedBy === "updated" ? "last updated this" : "dates this"} ${when(entry.dated)} UTC`
  if (entry.kind === "dated") return `${p} ${dated}.`
  if (entry.late) return `${p} ${dated}, but did not list it at ${when(entry.since)} UTC.`
  return `${p} ${dated}. First listed after ${when(entry.since)} UTC.`
}

const wrap = (text, width, indent) => clean(text).split("\n").flatMap((line) => {
  const out = []
  let row = ""
  for (const word of line.split(" ")) {
    if (row !== "" && row.length + word.length + 1 > width - indent.length) {
      out.push(indent + row)
      row = word
    } else row = row === "" ? word : `${row} ${word}`
  }
  return [...out, indent + row]
})

const TEST_RELEASE = /\d[\w.+]*[-.]?(alpha|beta|rc|canary|nightly|preview|dev|next|insiders?)(?![a-z])/i

/**
 * Picks come first, in the order chosen. Then edits and removals, in full. Additions follow by publisher, newest first. Two or more test
 * releases from one publisher become one row, so a nightly build cannot push a real release off the page.
 */
export const group = ({ entries, picks = [] }) => {
  const picked = picks.map((pick) => ({ entry: entries.find((e) => e.id === pick.entry), quote: pick.quote }))
  const changed = entries.filter((e) => e.kind !== "added" && e.kind !== "dated")
  const chosen = new Set(picks.map((pick) => pick.entry))
  const fresh = new Map()
  for (const entry of entries) {
    if (changed.includes(entry) || chosen.has(entry.id)) continue
    if (!fresh.has(entry.source)) fresh.set(entry.source, { publisher: entry.publisher, items: [], tests: [] })
    fresh.get(entry.source)[TEST_RELEASE.test(entry.title) ? "tests" : "items"].push(entry)
  }
  return { picked, changed: changed.filter((e) => !chosen.has(e.id)), fresh: [...fresh.values()].map((p) => p.tests.length > 1 ? p : { ...p, items: [...p.items, ...p.tests], tests: [] }) }
}

/** Sources a reader should know something about before trusting the rest. */
export const isTroubled = (c) => c.failures > 0 || c.reset || c.gap || c.answered !== undefined

export const testLine = (tests) => `${tests.length} test releases, latest ${tests[0].title}`

/** The quote as shown: a mark says when the item goes on after it. */
export const quoted = (entry) => entry.cut ? `${entry.quote} …` : entry.quote

/** The quote, unless it only repeats the title. */
export const saying = (entry) => {
  const plain = (text) => text.toLowerCase().replace(/^release\s+|^(?:rust-)?v(?=\d)|[^\p{L}\p{N}]+/gu, "")
  return plain(entry.title).includes(plain(entry.quote)) ? "" : quoted(entry)
}

export const summary = (edition) => {
  const seen = edition.coverage.filter((c) => c.failures === 0).length
  const count = (kinds, one, many) => {
    const n = edition.entries.filter((e) => kinds.includes(e.kind)).length
    return n === 0 ? [] : [`${n} ${n === 1 ? one : many}`]
  }
  const parts = [...count(["edited"], "edited", "edited"), ...count(["removed"], "removed", "removed"), ...count(["restored"], "back", "back"),
    ...count(["added"], "new", "new"), ...count(["dated"], "recent", "recent")]
  const replaced = edition.coverage.filter((c) => c.reset).length
  const found = [...parts, ...(replaced === 0 ? [] : [`${replaced} ${replaced === 1 ? "list" : "lists"} replaced`])]
  // A source that failed at the end may still have been read earlier in the same edition.
  const partly = edition.coverage.filter((c) => c.failures > 0 && c.seen > 0).length
  return `Read ${seen} of ${edition.coverage.length} sources${partly === 0 ? "" : `, and ${partly} more until ${partly === 1 ? "it" : "they"} stopped answering`}. ${seen + partly === 0 ? "Nothing is known." : found.length === 0 ? "No change seen." : `${found.join(", ")}.`}`
}

export const renderText = (edition, { color = false, width = 80, full = false } = {}) => {
  const paint = (code, text) => color ? `\u001b[${code}m${text}\u001b[0m` : text
  const out = [`${paint("1", clean(edition.title))}  ${paint("2", edition.id)}`, summary(edition), ""]
  for (const c of edition.corrections ?? []) out.push(...wrap(`Correction, ${c.at.slice(0, 10)}: ${c.text}`, width, "").map((line) => paint("33", line)), "")
  const troubled = edition.coverage.filter(isTroubled)
  for (const c of troubled) {
    const why = c.failures > 0
      ? `Not read: ${c.error}. ${c.last === null ? "Never read." : `Last read ${when(c.last)} UTC.`}`
      : c.reset ? "It replaced or emptied its whole list, so nothing is claimed about any item."
      : c.gap ? "The feed turned over between looks. Some items may be missing." : ""
    const where = c.answered === undefined ? "" : `The words come from ${c.answered}, where ${c.url} now leads.`
    out.push(...wrap([`${c.name}.`, why, where].filter((x) => x !== "").join(" "), width, "").map((line) => paint("31", line)))
  }
  if (troubled.length > 0) out.push("")
  const { picked, changed, fresh } = group(edition)
  const change = (entry, quote) => {
    out.push(...wrap(`${LABEL[entry.kind]}: ${entry.publisher}, ${entry.title}`, width, "").map((line) => paint(entry.kind === "removed" ? "1;31" : entry.diff !== null ? "1;33" : "1", line)))
    out.push(...wrap(claim(entry), width, "  "))
    // Word marks as `git diff --word-diff` prints them, so the change stays in its sentence and survives a pipe.
    if (entry.diff !== null) {
      const marked = entry.diff.map(({ op, text }) => op === "add" ? `{+${text}+}` : op === "del" ? `[-${text}-]` : op === "cut" ? " … " : text).join("")
      out.push(...wrap(marked.trim(), width, "  ").map((l) => l.replace(/\[-.*?-\]/g, (m) => paint("31", m)).replace(/\{\+.*?\+\}/g, (m) => paint("32", m))))
    }
    if (quote !== undefined) out.push(...wrap(`“${quote}”`, width, "  "))
    out.push(paint("2", `  ${clean(entry.url)}`), "")
  }
  for (const { entry, quote } of picked) change(entry, quote)
  for (const entry of changed) change(entry)
  const row = (entry) => {
    const day = entry.dated === null ? "undated   " : entry.dated.slice(0, 10)
    const [head, ...tail] = wrap(entry.title, width - 14, "")
    out.push(`  ${paint("2", day)}  ${head}${entry.late ? paint("33", "  listed late") : ""}`, ...tail.map((line) => " ".repeat(14) + line))
    if (!full && saying(entry) !== "" && /^\S+$/.test(entry.title)) {
      const [line, more] = wrap(entry.quote, width, " ".repeat(14))
      out.push(paint("2", more === undefined ? line : `${line.slice(0, width - 2)} …`))
    }
    if (full && saying(entry) !== "") out.push(...wrap(quoted(entry), width, " ".repeat(14)).map((l) => paint("2", l)))
    if (full) out.push(paint("2", " ".repeat(14) + clean(entry.url)))
  }
  for (const { publisher, items, tests } of fresh) {
    out.push(paint("1", clean(publisher)))
    for (const entry of full ? items : items.slice(0, 3)) row(entry)
    if (!full && items.length > 3) out.push(paint("2", `              ${items.length - 3} more`))
    if (full) tests.forEach(row)
    else if (tests.length > 0) out.push(...wrap(testLine(tests), width, " ".repeat(14)).map((l) => paint("2", l)))
  }
  if (fresh.length > 0) out.push("")
  if (edition.pointers.length > 0) {
    out.push(paint("1", "Shared links, not read"))
    for (const entry of full ? edition.pointers : edition.pointers.slice(0, 5)) out.push(...wrap(entry.title, width, "  "), paint("2", `  ${clean(entry.url)}`))
    if (!full && edition.pointers.length > 5) out.push(paint("2", `  ${edition.pointers.length - 5} more`))
    out.push("")
  }
  if (!full && edition.entries.length + edition.pointers.length > 0) out.push(paint("2", `Quotes and links: signal read ${edition.id} --all`))
  return out.join("\n")
}
export { clean }
