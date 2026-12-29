import { diff, type Piece } from "./ledger.ts"
import type { Entry, Snapshot, Source } from "./store.ts"

/** What both renderings say. The page and the Markdown file differ only in markup. */
export interface Change {
  readonly entry: Entry
  readonly pieces: readonly Piece[]
  readonly causes: readonly { readonly source: Source; readonly arrived: boolean }[]
}
export type Step =
  | { readonly kind: "change"; readonly change: Change }
  /** Consecutive passes that left the answer alone. */
  | {
    readonly kind: "held"
    /** False while no answer was in force, so there was nothing to hold. */
    readonly answered: boolean
    readonly from: number
    readonly to: number
    readonly passes: number
    readonly searched: number
    readonly weighed: number
    readonly reasons: readonly string[]
    readonly discarded: number
  }

export const steps = (report: Snapshot): readonly Step[] => {
  const byId = new Map(report.sources.map((source) => [source.id, source]))
  const oldest = [...report.answers].reverse()
  const out: Step[] = []
  let text = ""
  for (const entry of oldest) {
    if (entry.outcome === "first" || entry.outcome === "changed") {
      const cites = new Set(Array.from(entry.text.matchAll(/\[(\d+)\]/gu), (match) => Number(match[1])))
      out.push({
        kind: "change",
        change: {
          entry,
          pieces: text ? diff(text, entry.text) : [["same", entry.text]],
          causes: entry.because.flatMap((id) => {
            const source = byId.get(id)
            return source ? [{ source, arrived: cites.has(id) }] : []
          })
        }
      })
      text = entry.text
      continue
    }
    const last = out.at(-1)
    const base = last?.kind === "held"
      ? last
      : { from: entry.at, passes: 0, searched: 0, weighed: 0, reasons: [], discarded: 0 }
    if (last?.kind === "held") out.pop()
    out.push({
      kind: "held",
      answered: text !== "",
      from: base.from,
      to: entry.at,
      passes: base.passes + 1,
      searched: base.searched + entry.searched,
      weighed: base.weighed + entry.fresh,
      reasons: entry.fresh && entry.outcome === "held" ? [...base.reasons, entry.reason] : base.reasons,
      discarded: base.discarded + (entry.outcome === "reworded" || (entry.outcome === "unsupported" && entry.text) ? 1 : 0)
    })
  }
  return out.reverse()
}

export const day = (at: number) => new Date(at).toISOString().slice(0, 10)

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`

export const minute = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`

/** What the program could and could not confirm, for the foot of every rendering. */
export const tally = ({ totals: { findings, found, missing, unquoted, unread } }: Snapshot) =>
  `${count(findings, "finding")}: ${found} with the quote on the page, ${missing} without it, ${unread} that could not be checked${
    unquoted ? `, ${unquoted} with no quote` : ""
  }`

/** The history line for passes that left the answer alone. The page and the file share its words. */
export const quiet = (step: Extract<Step, { kind: "held" }>) => {
  const passes = count(step.passes, "pass", "passes")
  const spent = step.searched ? `${count(step.searched, "search", "searches")}, ${count(step.weighed, "new quote")} weighed.` : "Sources reread."
  return { title: step.answered ? `Held through ${passes}` : `No supported answer after ${passes}`, spent }
}

/** Enough of the address to tell two pages of one site apart. */
export const site = (url: string) => {
  const { hostname, pathname } = new URL(url)
  const name = hostname.replace(/^www\./u, "") + pathname.replace(/\/$/u, "")
  return name.length > 64 ? `${name.slice(0, 63)}\u2026` : name
}

/** `was` is true for a passage an answer has relied on, which was therefore once on the page. */
export const standingOf = (source: Source, was: boolean): { readonly tone: "good" | "bad" | "quiet"; readonly text: string } => {
  switch (source.status) {
    case "found": {
      const read = `Quote on the page, read ${day(source.checked!)}`
      return source.tried! > source.checked!
        ? { tone: "quiet", text: `${read}. The latest attempt failed: ${source.note}` }
        : { tone: "good", text: read }
    }
    case "missing":
      return { tone: "bad", text: `${was ? "Quote no longer" : "Quote not"} on the page, read ${day(source.checked!)}` }
    case "gone":
      return { tone: "bad", text: `Page ${was ? "no longer exists" : "does not exist"}, tried ${day(source.checked!)}` }
    case "unread":
      return { tone: "quiet", text: `Could not read the page: ${source.note}` }
    default:
      return { tone: "quiet", text: "No quote to check" }
  }
}

/** Opens the page at the passage in browsers that support text fragments. Others open the top of the page. */
export const passageLink = (source: Source) => {
  const quote = source.quote?.split(/\s*(?:\[?\u2026\]?|\[?\.\.\.\]?)\s*/u).find((part) => part !== "")
  if (!quote || source.status !== "found") return source.url
  // A model can return half of a surrogate pair, which encodeURIComponent refuses.
  const encode = (text: string) => encodeURIComponent(text.toWellFormed()).replaceAll("-", "%2D")
  const words = quote.split(/\s+/u)
  const text = words.length > 12 ? `${encode(words.slice(0, 5).join(" "))},${encode(words.slice(-5).join(" "))}` : encode(quote)
  return `${source.url}#:~:text=${text}`
}

/** One line on what the question is doing now. */
export const status = (report: Snapshot) => {
  const root = report.tree?.leads[0]
  if (report.active) return "Searching now"
  if (!root) return "Not started"
  return root.status === "finished" || root.status === "pruned" ? "Watching its sources" : "Open"
}

export const failure = (stage: string) => {
  const [task, detail] = [stage.slice(0, stage.indexOf("-")), stage.slice(stage.indexOf("-") + 1)]
  const what: Readonly<Record<string, string>> = {
    plan: "planning the searches",
    research: "a search",
    synthesize: "reviewing the evidence",
    answer: "weighing the answer"
  }
  const why: Readonly<Record<string, string>> = {
    transport: "the model provider could not be reached",
    invalid: "the model replied in a form that could not be used",
    incomplete: "the model stopped before finishing",
    call_timeout: "the model took too long",
    authentication: "the model provider rejected the key"
  }
  if (stage === "answer-invalid") return "The model gave no usable answer, so the new evidence is still to be weighed"
  if (stage === "insufficient-reports") return "Too many searches failed, so the pass was not counted"
  return what[task] ? `Failed ${what[task]}: ${why[detail] ?? detail.replaceAll("_", " ")}` : stage.replaceAll("-", " ")
}

/** Why the latest pass fell short, in words. Undefined when it finished. */
export const shortfall = (report: Snapshot) => {
  if (report.active) return undefined
  const [round] = report.rounds
  const [entry] = report.answers
  if (round && round.stage !== "complete" && round.stage !== "researching" && round.stage !== "planning") return failure(round.stage)
  if (round && round.stage !== "complete") return "The pass was interrupted"
  return entry?.outcome === "unweighed" ? failure(entry.reason) : undefined
}
