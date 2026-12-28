import type { Snapshot, Source } from "./store.ts"
import { count, day, passageLink, quiet, shortfall, site, standingOf, status, steps, tally } from "./view.ts"

/** Claims and quotes come from the web. Keep them on one line and out of the document's structure. */
const plain = (text: string) => text.replace(/\s+/gu, " ").trim().replace(/([\\`*_{}[\]<>#|~])/gu, "\\$1")
const link = (source: Source) => `[${plain(site(source.url))}](<${passageLink(source).replace(/[<>]/gu, encodeURIComponent)}>)`
const cite = (text: string) => plain(text).replace(/\\\[(\d+)\\\]/gu, "[^$1]")

/** The campaign as one Markdown file, for people who keep research in a repository. */
export const markdown = (report: Snapshot) => {
  const question = report.tree?.leads[0]?.question
  if (!question) return "# No research yet\n\nThe first pass has not started.\n"
  const cited = new Set(report.answer?.cites)
  const lost = new Set(report.answer?.lost)
  /** History can cite findings the current answer no longer does. Those have no footnote to point to. */
  const past = (text: string) => cite(text.replace(/\s*\[(\d+)\]/gu, (mark, id: string) => cited.has(Number(id)) ? mark : ""))
  const out = [`# ${plain(question)}`, ""]
  if (report.answer) {
    out.push(cite(report.answer.text), "", `Answer in force since ${day(report.answer.at)}. ${status(report)}.`, "")
    if (lost.size) {
      out.push(`> **Check this answer.** ${count(lost.size, "passage")} it cites ${lost.size === 1 ? "is" : "are"} no longer on the cited page.`, "")
    }
  } else out.push(`No supported answer yet. ${status(report)}.`, "")
  const all = steps(report)
  if (all.length) out.push("## What changed", "")
  for (const step of all) {
    if (step.kind === "held") {
      const { spent, title } = quiet(step)
      out.push(`- **${day(step.to)}** ${title}. ${spent}`)
      continue
    }
    const { causes, entry, pieces } = step.change
    out.push(`- **${day(entry.at)}** ${entry.outcome === "first" ? "First answer." : "Changed."} ${past(entry.reason)}`)
    if (entry.outcome === "changed") {
      const words = pieces.flatMap(([kind, text]) => {
        const body = kind === "removed" ? plain(text.replace(/\s*\[\d+\]/gu, "")) : past(text)
        return body ? [kind === "same" ? body : kind === "added" ? `**${body}**` : `~~${body}~~`] : []
      })
      out.push(`  - ${words.join(" ")}`)
    }
    for (const { arrived, source } of causes) {
      out.push(`  - ${arrived ? "New source" : "Lost source"} ${link(source)}: "${plain(source.quote ?? source.claim)}"`)
    }
  }
  if (all.length) out.push("")
  for (const source of report.sources) {
    if (cited.has(source.id)) out.push(`[^${source.id}]: ${link(source)} "${plain(source.quote ?? source.claim)}" ${standingOf(source, true).text}.`)
  }
  const failed = shortfall(report)
  if (failed) out.push("", `Last pass: ${failed}.`)
  out.push("", `${tally(report)}.`, "")
  return out.join("\n")
}
