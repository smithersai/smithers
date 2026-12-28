/**
 * Picks are how a person or an agent edits an edition: they choose entries to put first and the sentences to show.
 * They never write one. A checker for written sentences would have to understand them; a checker for whole
 * sentences copied from a snapshot only has to find them.
 */
import { parseSource } from "./feed.mjs"
import { sentenceEnds, wrapped } from "./text.mjs"

export const PICKS = 5
const LONGEST = 420

/** The text of the item an entry quotes, read again from its snapshot. */
export const textOf = (entry, records, snapshot) => {
  const look = records.find((r) => r.source?.id === entry.source && r.snapshot === entry.snapshot)
  return look === undefined ? "" : parseSource(look.source, snapshot(look.snapshot)).find((item) => item.key === entry.key)?.text ?? ""
}

/** Whether a quote may start or stop between two parts of a text. */
const boundary = (before, after) => {
  if (before === "" || after === "") return true
  if (before.endsWith("\n")) return boundary(before.slice(0, -1), `\n${after}`)
  if (after.startsWith("\n")) return !wrapped(before.slice(before.lastIndexOf("\n") + 1), after.slice(1).split("\n", 1)[0])
  return /^ | $/.test(after[0] + before.at(-1)) && sentenceEnds(before.trimEnd(), after.trimStart())
}

const checkQuote = (quote, text) => {
  if (typeof quote !== "string" || quote.trim() === "") return "\"quote\" is missing"
  if (quote.length > LONGEST) return `the quote has ${quote.length} characters; the limit is ${LONGEST}`
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    if (boundary(text.slice(0, at), text.slice(at)) && boundary(text.slice(0, at + quote.length), text.slice(at + quote.length))) return null
  }
  return text.includes(quote) ? "quote whole sentences, so that nothing which limits them is cut" : "the source does not contain this quote"
}

/** Returns `{ picks, errors }`. Picks are kept only when every one of them passes. */
export const checkPicks = (input, edition, records, snapshot) => {
  const list = Array.isArray(input?.picks) ? input.picks : null
  if (list === null) return { picks: [], errors: ["expected { \"picks\": [{ \"entry\", \"quote\" }] }"] }
  const errors = list.length > PICKS ? [`${list.length} picks; the limit is ${PICKS}`] : []
  const used = new Set()
  for (const pick of list) {
    const id = typeof pick?.entry === "string" ? pick.entry : "a pick without an \"entry\" id"
    const entry = edition.entries.find((e) => e.id === id)
    const reason = edition.pointers.some((e) => e.id === id) ? "nobody read the linked page, so it cannot be quoted"
      : entry === undefined ? "no such entry in this edition"
      : used.has(id) ? "picked twice"
      : checkQuote(pick.quote, textOf(entry, records, snapshot))
    used.add(id)
    if (reason !== null) errors.push(`${id}: ${reason}`)
  }
  return { picks: errors.length === 0 ? list.map(({ entry, quote }) => ({ entry, quote })) : [], errors }
}
