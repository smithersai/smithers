import { Schema } from "effect"
import { normalize } from "./tree.ts"

/**
 * The answer ledger. One rule makes a change explainable: the text can change only when a source did.
 *
 * Two runs of a model over the same sources word things differently. Without this rule a reader cannot tell that drift
 * from news, so a rewrite that names no new or lost source is recorded and discarded.
 */
export const Proposal = Schema.Struct({
  answer: Schema.String.check(Schema.isTrimmed(), Schema.isMaxLength(1200)),
  because: Schema.Array(Schema.Int).check(Schema.isMaxLength(40)),
  reason: Schema.String
})
export type Proposal = typeof Proposal.Type

export type Outcome =
  /** The first supported answer. */
  | "first"
  /** A source made the answer change. */
  | "changed"
  /** The evidence was considered and the answer stands. */
  | "held"
  /** The model rewrote the answer without naming a source that arrived or was lost. Discarded. */
  | "reworded"
  /** The proposal cited nothing, or cited a passage that is not on its page. Discarded. */
  | "unsupported"
  /** The model could not be asked, or gave no usable reply. The evidence waits for the next pass. */
  | "unweighed"

export interface Ground {
  /** Findings whose passage is on the cited page now. */
  readonly found: ReadonlySet<number>
  /** Found findings that the current answer has not taken into account. */
  readonly fresh: ReadonlySet<number>
  /** Findings the current answer cites whose passage has since disappeared. */
  readonly lost: ReadonlySet<number>
  /** Fresh and lost findings that no earlier pass has weighed. A change needs at least one of them. */
  readonly news: ReadonlySet<number>
  /** The located passages themselves. */
  readonly quotes: ReadonlyMap<number, string>
  readonly question: string
}

export const citations = (text: string) => [...new Set(Array.from(text.matchAll(/\[(\d{1,9})\]/gu), (m) => Number(m[1])))]

export interface Decision {
  readonly outcome: Outcome
  readonly text: string
  readonly because: readonly number[]
  /** Why a proposal was discarded. The model reads it before a second attempt, and the reader when that fails too. */
  readonly problem?: string
}

/** Numbers as values: 1,000,000 and 1000000 are one number, and so are the 4 of 2027-04-30 and the 04 of 04/30. */
const numbers = (text: string) =>
  new Set(
    Array.from(
      // A comma after a grouped number is punctuation unless a digit follows it.
      text.normalize("NFKC").matchAll(/\d{1,3}(?:,\d{3})+(?!\d|,\d)(?:\.\d+)?|\d+(?:\.\d+)*/gu),
      ([value]) => value.replaceAll(",", "").replace(/^0+(?=\d)/u, "").replace(/^(\d+)\.0+$/u, "$1")
    )
  )

/**
 * The numbers in an answer that no cited passage states. A researcher's paraphrase can hold a date that its quote does
 * not, and a reader who follows the citation then finds nothing to check it against.
 */
export const unstated = (answer: string, ground: Pick<Ground, "quotes" | "question">) => {
  const stated = numbers([ground.question, ...citations(answer).map((id) => ground.quotes.get(id) ?? "")].join("\n"))
  return [...numbers(answer.replace(/\[\d{1,9}\]/gu, " "))].filter((value) => !stated.has(value))
}

export const decide = (current: string | undefined, proposal: Proposal, ground: Ground): Decision => {
  const kept = current ?? ""
  const cites = citations(proposal.answer)
  // Agreeing with the current answer needs no support. A lost source is reported beside it either way.
  if (current !== undefined && (proposal.answer === "" || normalize(proposal.answer) === normalize(current))) {
    return { outcome: "held", text: kept, because: [] }
  }
  if (!cites.length || cites.some((id) => !ground.found.has(id))) {
    return { outcome: "unsupported", text: kept, because: [], problem: "It cited no passage, or one that is not in evidence." }
  }
  const loose = unstated(proposal.answer, ground)
  if (loose.length) {
    return { outcome: "unsupported", text: kept, because: [], problem: `No passage it cited states ${loose.join(", ")}.` }
  }
  if (current === undefined) return { outcome: "first", text: proposal.answer, because: cites }
  // The named cause has to do its work in the text: a new source is cited, a lost one no longer is.
  const because = [...new Set(proposal.because)].filter((id) =>
    ground.fresh.has(id) ? cites.includes(id) : ground.lost.has(id) && !cites.includes(id)
  )
  // Evidence that was weighed before and changed nothing cannot, on its own, change the answer today.
  return because.some((id) => ground.news.has(id))
    ? { outcome: "changed", text: proposal.answer, because }
    : {
      outcome: "reworded",
      text: kept,
      because: [],
      problem: "It changed the answer without naming in because a fresh ID that it cites or a lost ID that it dropped."
    }
}

export type Piece = readonly ["same" | "added" | "removed", string]

/** A word diff for short answers. When little survives, both texts are shown whole: scattered common words help nobody. */
export const diff = (before: string, after: string): readonly Piece[] => {
  const a = before.split(/(?<=\s)/u).filter(Boolean)
  const b = after.split(/(?<=\s)/u).filter(Boolean)
  const same = (x: string, y: string) => x.trim() === y.trim()
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] = same(a[i]!, b[j]!) ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  const pieces: [Piece[0], string][] = []
  const push = (kind: Piece[0], word: string) => {
    const last = pieces.at(-1)
    if (last?.[0] === kind) last[1] += word
    else pieces.push([kind, word])
  }
  if (table[0]![0]! < 0.4 * Math.max(a.length, b.length)) {
    return ([["removed", before], ["added", after]] as const).filter(([, text]) => text !== "")
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i]!, b[j]!)) {
      push("same", b[j]!)
      i++
      j++
    } else if (i < a.length && (j === b.length || table[i + 1]![j]! >= table[i]![j + 1]!)) push("removed", a[i++]!)
    else push("added", b[j++]!)
  }
  return pieces
}
