import type { Snapshot, Source } from "./store.ts"
import type { Lead } from "./tree.ts"
import { type Change, count, day, minute, passageLink, quiet, shortfall, site, standingOf, status, type Step, steps, tally } from "./view.ts"

const escape = (text: string) =>
  text.replace(/[&<>"']/gu, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]!)

const style = `
:root{color-scheme:light dark;--paper:#fbfaf6;--card:#fff;--ink:#211d18;--soft:#6a6259;--line:#e4dfd5;--water:#0c6a61;
--wash:#e3f1ee;--ember:#a2391c;--burn:#fbe9e3;--mark:#fff3cf}
@media(prefers-color-scheme:dark){:root{--paper:#171512;--card:#201d19;--ink:#efeae1;--soft:#a79e91;--line:#38332c;
--water:#6cc9bd;--wash:#17332f;--ember:#f0957a;--burn:#3b2018;--mark:#4a3d16}}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:1rem}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:46rem;margin:0 auto;padding:1.5rem 1.25rem 5rem;overflow-wrap:anywhere}
a{color:var(--water);text-underline-offset:.15em}a:focus-visible,summary:focus-visible{outline:2px solid var(--water);outline-offset:3px;border-radius:3px}
header{display:flex;justify-content:space-between;gap:1rem;color:var(--soft);font-size:.875rem}
.pill{color:var(--water);font-weight:600}
h1{font:600 clamp(1.6rem,5vw,2.25rem)/1.2 "Iowan Old Style",Charter,Georgia,serif;margin:2.5rem 0 1.25rem;text-wrap:balance}
h2{font-size:1rem;margin:3rem 0 .9rem}
.answer{font:1.2rem/1.6 "Iowan Old Style",Charter,Georgia,serif;margin:0}
.meta{color:var(--soft);font-size:.875rem;margin:.9rem 0 0}
sup{font:600 .7em/0 system-ui,sans-serif;margin-left:.1em}sup a{text-decoration:none;padding:.1em .15em}
.lost sup a,sup a.lost{color:var(--ember);text-decoration:line-through}
.alert{border-left:3px solid var(--ember);background:var(--burn);padding:.75rem 1rem;margin:1.25rem 0 0;border-radius:0 6px 6px 0}
.steps{list-style:none;margin:0;padding:0;border-left:2px solid var(--line)}
.steps>li{position:relative;padding:0 0 1.6rem 1.4rem}
.steps>li:last-child{padding-bottom:0}
.steps>li::before{content:"";position:absolute;left:-7px;top:.42em;width:12px;height:12px;border-radius:50%;background:var(--water)}
.steps>li.held{color:var(--soft);font-size:.9rem}
.steps>li.held::before{background:var(--paper);border:2px solid var(--line)}
.steps h3{font-size:1rem;margin:0}.steps h3 time{color:var(--soft);font-weight:400;font-size:.875rem;margin-left:.4rem}
.steps p{margin:.35rem 0 0}.steps details{margin-top:.6rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:.85rem 1rem;margin:.75rem 0 0}
.card p{margin:0}.card .meta{margin-top:.5rem}
blockquote{margin:0;font-family:"Iowan Old Style",Charter,Georgia,serif;font-size:1.05rem}
blockquote::before{content:"\\201c"}blockquote::after{content:"\\201d"}
.why{font-weight:600;font-size:.875rem;margin-bottom:.35rem!important}
.why.good{color:var(--water)}.bad{color:var(--ember);font-weight:600}
ins{background:var(--wash);text-decoration:none;border-radius:3px;box-decoration-break:clone;padding:.05em .1em}
del{color:var(--soft);text-decoration-color:var(--ember)}
summary{cursor:pointer;color:var(--water)}details>:not(summary){margin-top:.75rem}
ol.sources{list-style:none;margin:0;padding:0}.sources>li{padding:1rem 0;border-top:1px solid var(--line)}
.sources>li:target{background:var(--mark);box-shadow:0 0 0 .6rem var(--mark);border-radius:2px}
.n{font-weight:600;margin-right:.4rem}
ul.tree,ul.tree ul{list-style:none;margin:0;padding:0}ul.tree ul{padding-left:1.1rem;border-left:1px solid var(--line);margin-left:.2rem}
.tree li{padding:.35rem 0}.tree span{color:var(--soft);font-size:.875rem}
footer{color:var(--soft);font-size:.875rem;margin-top:3rem;border-top:1px solid var(--line);padding-top:1rem}
@media print{details>*{display:block}.steps>li{break-inside:avoid}}
`

const time = (at: number) => `<time datetime="${new Date(at).toISOString()}">${day(at)}</time>`

/** Citation numbers follow the answer's reading order. A reader should not have to meet a database key like [1043]. */
const numbering = (report: Snapshot) => {
  const numbers = new Map<number, number>()
  const add = (id: number) => numbers.has(id) || numbers.set(id, numbers.size + 1)
  report.answer?.cites.forEach(add)
  for (const source of report.sources) add(source.id)
  return numbers
}

const outside = (source: Source, label: string) =>
  `<a href="${escape(passageLink(source))}" rel="noopener noreferrer nofollow" target="_blank">${escape(label)}</a>`

export const page = (report: Snapshot, now: number) => {
  const root = report.tree?.leads[0]
  const numbers = numbering(report)
  const lost = new Set(report.answer?.lost)
  const cited = new Set(report.answer?.cites)
  const prose = (text: string) =>
    escape(text).replace(/\s*\[(\d+)\]/gu, (_, key: string) => {
      const number = numbers.get(Number(key))
      return number ? `<sup><a href="#s${number}"${lost.has(Number(key)) ? " class=\"lost\"" : ""}>${number}</a></sup>` : ""
    })

  const cause = ({ arrived, source }: Change["causes"][number]) =>
    `<div class="card"><p class="why ${arrived ? "good" : "bad"}">${arrived ? "New source" : "Lost source"}</p>
<blockquote>${escape(source.quote ?? source.claim)}</blockquote>
<p class="meta">${outside(source, site(source.url))} · ${escape(standingOf(source, true).text)}</p></div>`

  const step = (item: Step) => {
    if (item.kind === "held") {
      const { spent, title } = quiet(item)
      const extra = item.discarded
        ? ` ${count(item.discarded, "rewrite")} discarded for want of a source.`
        : ""
      const reasons = item.reasons.length
        ? `<details><summary>Why it held</summary><ul>${item.reasons.map((reason) => `<li>${prose(reason)}</li>`).join("")}</ul></details>`
        : ""
      return `<li class="held">${title}, ${
        day(item.from) === day(item.to) ? "" : `${time(item.from)} to `
      }${time(item.to)}. ${spent}${extra}${reasons}</li>`
    }
    const { causes, entry, pieces } = item.change
    const first = entry.outcome === "first"
    const shown = first ? causes.slice(0, 1) : causes
    const text = pieces.map(([kind, words]) =>
      kind === "same" ? prose(words) : kind === "added" ? `<ins>${prose(words)}</ins>` : `<del>${escape(words.replace(/\s*\[\d+\]/gu, ""))}</del>`
    ).join(" ")
    const change = first ? "" : `<div class="card"><p>${text}</p></div>`
    return `<li><h3>${first ? "First answer" : "Answer changed"}<time datetime="${new Date(entry.at).toISOString()}">${minute(entry.at)}</time></h3><p>${prose(entry.reason)}</p>${change}${
      shown.map(cause).join("")
    }${first ? `<details><summary>Read the first answer</summary><p>${text}</p></details>` : ""}</li>`
  }

  const source = (item: Source) => {
    const { text, tone } = standingOf(item, true)
    return `<li id="s${numbers.get(item.id)}"><p style="margin:0"><span class="n">${numbers.get(item.id)}</span>${escape(item.claim)}</p>
${item.quote ? `<blockquote style="margin:.5rem 0 0">${escape(item.quote)}</blockquote>` : ""}
<p class="meta">${outside(item, site(item.url))} · <span class="${tone}">${escape(text)}</span></p></li>`
  }

  const leads = (parent: number | null): string => {
    const children = report.tree!.leads.filter((lead: Lead) => lead.parent === parent)
    const label = { open: "Open", waiting: "Waiting for the questions below", finished: "Answered", pruned: "Dropped" }
    return children.length
      ? `<ul${parent === null ? " class=\"tree\"" : ""}>${
        children.map((lead) =>
          `<li>${escape(lead.question)}<br><span>${label[lead.status]} · ${count(lead.passes, "pass", "passes")}${
            lead.reason ? ` · ${escape(lead.reason)}` : ""
          }</span>${leads(lead.id)}</li>`
        ).join("")
      }</ul>`
      : ""
  }

  // The oldest reading. One fresh page must not vouch for another that has not been readable for a month.
  const readings = report.sources.filter((item) => cited.has(item.id)).map((item) => item.checked ?? 0)
  const reread = readings.length ? Math.min(...readings) : 0
  const history = steps(report)
  const current = report.sources.filter((item) => cited.has(item.id)).sort((a, b) => numbers.get(a.id)! - numbers.get(b.id)!)
  const former = report.sources.filter((item) => !cited.has(item.id))
  const failed = shortfall(report)
  const received = report.rounds[0]
  const progress = report.active
    ? received?.planned ? `${received.received} of ${received.planned} searches have reported. Reload for the latest.` : "Planning the searches."
    : ""

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(root?.question ?? "Smithers Research")}</title><style>${style}</style></head><body><main>
<header><span>Smithers Research</span><span class="pill" role="status">${status(report)}</span></header>
<h1>${escape(root?.question ?? "No question yet")}</h1>
${
    report.answer
      ? `<p class="answer">${prose(report.answer.text)}</p>
<p class="meta">In force since ${time(report.answer.at)}. ${reread ? `Every source read since ${time(reread)}.` : ""} ${progress}</p>`
      : `<p class="answer">${report.active ? "Looking for the first answer." : "No supported answer yet."}</p>
<p class="meta">${progress || "An answer appears once a quoted passage is found on the page it cites."}</p>`
  }
${
    lost.size
      ? `<p class="alert"><strong>Check this answer.</strong> ${
        lost.size === 1 ? "One passage it cites is" : `${lost.size} passages it cites are`
      } no longer on the cited page. The answer may be out of date.</p>`
      : ""
  }
${failed ? `<p class="alert"><strong>The last pass did not finish.</strong> ${escape(failed)}. The next pass tries again.</p>` : ""}
${history.length ? `<h2>What changed</h2><ol class="steps">${history.map(step).join("")}</ol>` : ""}
${current.length ? `<h2>Sources for this answer</h2><ol class="sources">${current.map(source).join("")}</ol>` : ""}
${
    former.length
      ? `<details><summary>${count(former.length, "earlier source")}</summary><ol class="sources">${former.map(source).join("")}</ol></details>`
      : ""
  }
${root ? `<h2>Questions explored</h2>${leads(null)}` : ""}
<footer>${tally(report)}.
A located quote shows the page says those words. It does not show that they are true.<br>Written ${time(now)}.</footer>
</main></body></html>`
}
