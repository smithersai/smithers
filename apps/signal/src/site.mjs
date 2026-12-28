/** The website: static files, no script, no third-party request. Every value from a source is escaped. */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { auditIssue } from "./audit.mjs"
import { claim, group, isTroubled, LABEL, quoted, renderText, saying, summary, testLine, when } from "./term.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const FONTS = join(HERE, "../../patterns-site/site/fonts")
const MARK = "M60 4H24C12 4 4 12 4 23C4 31 8 37 14 39L19 34H27L32 39H41C47 39 47 48 41 48H32L27 43H19L14 48H7L4 60H40C52 60 60 52 60 41C60 33 56 27 50 25L45 30H37L32 25H23C17 25 17 16 23 16H32L37 21H45L50 16H57Z"

export const esc = (value) => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufffe\uffff]/g, "")
  .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd")
  .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c])
const href = (url) => {
  try {
    const { protocol } = new URL(url)
    return protocol === "https:" || protocol === "http:" ? esc(url) : "#"
  } catch {
    return "#"
  }
}
const time = (iso) => `<time datetime="${esc(iso)}">${esc(when(iso))}</time>`
const day = (iso) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" })
const short = (iso) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })

const CSS = readFileSync(join(HERE, "site.css"), "utf8")

const page = ({ title, description, root, body, path, url }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">
${url === undefined ? "" : `<link rel="canonical" href="${esc(url + path)}">`}
<link rel="icon" href="${root}mark.svg">${url === undefined ? "" : `<link rel="alternate" type="application/atom+xml" title="${esc(title)}" href="${root}feed.xml">`}
<link rel="alternate" type="text/plain" title="Plain text" href="${root}latest.txt"><link rel="stylesheet" href="${root}signal.css"></head>
<body>${body}</body></html>
`

/** The last 28 days, one mark each. A day without an edition is drawn as a gap. */
const strip = (editions, current, root) => {
  const end = Date.parse(`${editions.at(-1).date}T00:00:00Z`)
  const by = new Map([...editions, ...editions.filter((e) => e.id === current)].map((e) => [e.date, e]))
  const cells = []
  for (let i = 27; i >= 0; i--) {
    const date = new Date(end - i * 86_400_000).toISOString().slice(0, 10)
    const edition = by.get(date)
    cells.push(edition === undefined
      ? `<li><span title="${date}: no edition"><i class="gap"></i></span></li>`
      : `<li><a href="${root}issue/${edition.id}/" title="${date}: ${esc(summary(edition))}"${edition.id === current ? " aria-current=\"page\"" : ""}><i></i><b>${date}</b></a></li>`)
  }
  return `<nav class="strip" aria-label="Last 28 days"><ol>${cells.join("")}</ol></nav>`
}

const diffHtml = (parts) => `<div class="diff">${parts.map(({ op, text }) =>
  op === "add" ? `<ins>${esc(text)}</ins>` : op === "del" ? `<del>${esc(text)}</del>` : op === "cut" ? "<span class=\"cut\"> … </span>" : esc(text)).join("")}</div>`

const receipt = (entry, records, label = "Receipt") => {
  // Two looks can hold the same bytes from different addresses, so the time decides.
  const at = entry.kind === "removed" ? entry.since : entry.seen
  const held = records.filter((r) => r.source?.id === entry.source && r.snapshot === entry.snapshot)
  const look = held.find((r) => r.at === at) ?? held[0]
  return `<details class="receipt"><summary>${label}</summary><dl>
<div><dt>Read</dt><dd>${time(entry.seen)} UTC</dd></div>${entry.since === null ? "" : `<div><dt>Look before</dt><dd>${time(entry.since)} UTC</dd></div>`}
${entry.dated === null ? "" : `<div><dt>Publisher’s date</dt><dd>${time(entry.dated)} UTC</dd></div>`}
<div><dt>From</dt><dd><a href="${href(look?.answered ?? look?.source.url ?? entry.url)}">${esc(look?.answered ?? look?.source.url ?? entry.url)}</a></dd></div>
<div><dt>${entry.kind === "removed" ? "Listed in" : "Snapshot"}</dt><dd><code>${esc(entry.snapshot)}</code></dd></div>
${entry.other === null ? "" : `<div><dt>${entry.kind === "removed" ? "Absent from" : "Previous"}</dt><dd><code>${esc(entry.other)}</code></dd></div>`}</dl></details>`
}

const troubled = (edition) => {
  const rows = edition.coverage.filter(isTroubled).map((c) => `<li><b>${esc(c.name)}</b> ${
    c.failures > 0 ? `${esc(c.error)}. ${c.last === null ? "Never read." : `Last read ${time(c.last)} UTC.`}`
      : c.reset ? "Replaced or emptied its whole list. Nothing is claimed about any item."
      : c.gap ? "Turned over between looks. Some items may be missing." : ""}${
    c.answered === undefined ? "" : ` The words come from <a href="${href(c.answered)}">${esc(c.answered)}</a>, where ${esc(c.url)} now leads.`}</li>`)
  return rows.length === 0 ? "" : `<section class="trouble" aria-labelledby="unread"><h2 id="unread">${edition.coverage.some((c) => c.failures > 0 || c.reset || c.gap) ? "Not fully read" : "Read somewhere else"}</h2><ul>${rows.join("")}</ul></section>`
}

/** A quiet day still leads somewhere: the last edition that had something in it. */
const quiet = (edition, editions, root) => {
  const last = editions.slice(0, editions.findIndex((e) => e.id === edition.id)).findLast((e) => e.entries.length > 0)
  return last === undefined ? "" : `<p class="quiet"><a href="${root}issue/${last.id}/">Last change: ${esc(day(`${last.date}T00:00:00Z`))}</a></p>`
}

const render = (edition, editions, records, root, feed) => {
  const { picked, changed, fresh } = group(edition)
  const item = (entry) => `<li id="e-${entry.id}"><a class="title" href="${href(entry.url)}">${esc(entry.title)}</a>
${saying(entry) === "" ? "" : `<q cite="${href(entry.url)}">${esc(quoted(entry))}</q>`}${receipt(entry, records, `${entry.late ? "<mark>listed late</mark> " : ""}${entry.dated === null ? "No date" : esc(short(entry.dated))}<b> receipt</b>`)}</li>`
  const pointers = edition.pointers.length === 0 ? "" : `<section class="pointers"><h2>Shared links, not read</h2><ul>${
    edition.pointers.map((p) => `<li><a href="${href(p.url)}">${esc(p.title)}</a> <span>via ${esc(p.publisher)}</span></li>`).join("")}</ul></section>`
  return `<header class="mast"><a class="brand" href="${root}"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="${MARK}"/></svg>${esc(edition.title)}</a>
<nav><a href="${root}archive/">Archive</a>${feed ? `<a href="${root}feed.xml">Feed</a>` : ""}</nav></header>
<main><h1>${esc(day(`${edition.date}T00:00:00Z`))}</h1><p class="sum">${esc(summary(edition))}</p>
${strip(editions, edition.id, root)}${(edition.corrections ?? []).map((c) => `<section class="trouble"><h2>Correction, ${esc(c.at.slice(0, 10))}</h2><p>${esc(c.text)}</p></section>`).join("")}${troubled(edition)}
${picked.length === 0 ? "" : `<section class="picks" aria-label="Start here">${picked.map(({ entry, quote }) => `<article id="e-${entry.id}" class="${entry.kind}">
<h2><em>${LABEL[entry.kind]}</em> <a href="${href(entry.url)}">${esc(entry.publisher)}, ${esc(entry.title)}</a></h2>
<blockquote cite="${href(entry.url)}">${esc(quote)}</blockquote>
<p>${esc(claim(entry))}</p>${entry.diff === null ? "" : diffHtml(entry.diff)}${receipt(entry, records)}</article>`).join("")}</section>`}
${changed.length === 0 ? "" : `<section class="changed" aria-labelledby="changed"><h2 id="changed">Changed after it was read</h2>${changed.map((entry) => `<article id="e-${entry.id}" class="${entry.kind}">
<h3><em>${LABEL[entry.kind]}</em> <a href="${href(entry.url)}">${esc(entry.publisher)}, ${esc(entry.title)}</a></h3>
<p>${esc(claim(entry))}</p>
${entry.diff === null ? `<blockquote cite="${href(entry.url)}">${esc(quoted(entry))}</blockquote>` : diffHtml(entry.diff)}${receipt(entry, records)}</article>`).join("")}</section>`}
${fresh.map(({ publisher, items, tests }) => `<section class="pub"><h2>${esc(publisher)}</h2><div>${items.length === 0 ? "" : `<ul>${items.slice(0, 3).map(item).join("")}</ul>`}${
    items.length > 3 ? `<details class="more"><summary>${items.length - 3} more</summary><ul>${items.slice(3).map(item).join("")}</ul></details>` : ""}${
    tests.length > 0 ? `<details class="more"><summary>${esc(testLine(tests))}</summary><ul>${tests.map(item).join("")}</ul></details>` : ""}</div></section>`).join("")}
${edition.entries.length > 0 ? "" : quiet(edition, editions, root)}${pointers}</main>
<footer><details><summary>${edition.coverage.length} ${edition.coverage.length === 1 ? "source" : "sources"}</summary><table><thead><tr><th>Source</th><th>Last read, UTC</th><th>Watched since</th></tr></thead><tbody>${
    edition.coverage.map((c) => `<tr><td><a href="${href(c.url)}">${esc(c.name)}</a></td><td>${c.last === null ? "never" : time(c.last)}</td><td>${c.started === null ? "" : esc(c.started.slice(0, 10))}</td></tr>`).join("")
  }</tbody></table></details><p><a href="${root}issue/${edition.id}/edition.json">JSON</a> <a href="${root}issue/${edition.id}/edition.txt">Text</a></p></footer>`
}

const RULES = {
  "source-not-read": ["source was not read", "sources were not read"],
  "link-called-primary": ["shared link was labeled a primary source", "shared links were labeled primary sources"],
  "brief-without-source": ["brief named no source", "briefs named no source"],
  "internal-id-in-copy": ["sentence printed an internal ID", "sentences printed an internal ID"],
  "headline-cut-off": ["headline was cut off", "headlines were cut off"],
  "same-sentence-twice": ["story repeated one sentence", "stories repeated one sentence"],
  "old-page-as-new": ["older page was presented as that day’s news", "older pages were presented as that day’s news"]
}

const renderLegacy = (issue, root) => {
  const counts = new Map()
  for (const { rule } of auditIssue(issue)) counts.set(rule, (counts.get(rule) ?? 0) + 1)
  return `<header class="mast"><a class="brand" href="${root}"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="${MARK}"/></svg>The Smithers Signal</a><nav><a href="${root}archive/">Archive</a></nav></header>
<main><h1>${esc(day(`${issue.date}T00:00:00Z`))}</h1><section class="trouble"><h2>Correction</h2><p>This issue was written by the first version of Signal, which did not check its sentences against its sources. Rely on the linked pages.</p><ul>${
    [...counts].map(([rule, n]) => `<li><b>${n}</b> ${RULES[rule][n === 1 ? 0 : 1]}</li>`).join("")}</ul></section>
<section class="pub"><h2>Links</h2><div><ul>${issue.stories.map((s) => `<li><a class="title" href="${href(s.sources[0]?.url)}">${esc(s.headline)}</a></li>`).join("")}</ul></div></section></main>
<footer><p><a href="${root}api/issue/${esc(issue.date)}">Original issue as JSON</a></p></footer>`
}

const atom = (editions, base) => {
  const latest = editions.at(-1)
  // A reader shows an entry again only when its time changes, and a correction has to be seen.
  const updated = (e) => (e.corrections ?? []).reduce((max, { at }) => at > max ? at : max, e.window.end)
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>${esc(latest.title)}</title><id>${esc(base)}/</id><link href="${esc(base)}/"/><link rel="self" href="${esc(base)}/feed.xml"/>
<updated>${esc(editions.map(updated).sort().at(-1))}</updated><author><name>${esc(latest.title)}</name></author>
${editions.slice(-30).reverse().map((e) => `<entry><title>${esc(`${e.id}: ${summary(e)}`)}</title><id>${esc(base)}/issue/${e.id}/</id><link href="${esc(base)}/issue/${e.id}/"/><updated>${esc(updated(e))}</updated><content type="text">${esc(renderText(e, { full: true, width: 100 }))}</content></entry>`).join("\n")}
</feed>
`
}

export const writeSite = (dir, editions, { url, legacy, records = [] } = {}) => {
  let files = 0
  const put = (path, text) => {
    const target = join(dir, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
    files++
  }
  const base = url?.replace(/\/+$/, "")
  const latest = editions.at(-1)
  put("signal.css", CSS)
  put("mark.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>path{fill:#6146ca}@media(prefers-color-scheme:dark){path{fill:#bdaaff}}</style><path d="${MARK}"/></svg>\n`)
  for (const name of ["Geist.woff2", "GeistMono.woff2"]) {
    if (!existsSync(join(FONTS, name))) continue
    mkdirSync(join(dir, "fonts"), { recursive: true })
    copyFileSync(join(FONTS, name), join(dir, "fonts", name))
    files++
  }
  const html = (edition, root, path) => page({ title: `${edition.title} · ${edition.id}`, description: summary(edition), root, path, url: base, body: render(edition, editions, records, root, base !== undefined) })
  put("index.html", html(latest, "./", "/"))
  put("latest.txt", renderText(latest, { full: true, width: 100 }) + "\n")
  for (const edition of editions) {
    put(`issue/${edition.id}/index.html`, html(edition, "../../", `/issue/${edition.id}/`))
    put(`issue/${edition.id}/edition.json`, JSON.stringify(edition, null, 1) + "\n")
    put(`issue/${edition.id}/edition.txt`, renderText(edition, { full: true, width: 100 }) + "\n")
    put(`api/issue/${edition.id}`, JSON.stringify(edition))
  }
  const old = legacy === undefined ? [] : readdirSync(legacy).filter((n) => /^\d{4}-\d\d-\d\d\.json$/.test(n)).sort().map((n) => ({ ...JSON.parse(readFileSync(join(legacy, n), "utf8")), date: n.slice(0, 10) }))
    .filter((issue) => !editions.some((e) => e.id === issue.date))
  for (const issue of old) {
    put(`issue/${issue.date}/index.html`, page({ title: `The Smithers Signal · ${issue.date}`, description: "An issue from the first version of Signal.", root: "../../", path: `/issue/${issue.date}/`, url: base, body: renderLegacy(issue, "../../") }))
    put(`api/issue/${issue.date}`, JSON.stringify(issue))
  }
  const rows = [...editions.map((e) => [e.id, e.date, summary(e)]), ...old.map((i) => [i.date, i.date, "First version. See its correction."])].map((row, index) => ({ row, index }))
    .sort((a, b) => b.row[1].localeCompare(a.row[1]) || b.index - a.index).map(({ row }) => row)
  put("archive/index.html", page({
    title: `${latest.title} · Archive`, description: "Every edition.", root: "../", path: "/archive/", url: base,
    body: `<header class="mast"><a class="brand" href="../"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="${MARK}"/></svg>${esc(latest.title)}</a>${base === undefined ? "" : "<nav><a href=\"../feed.xml\">Feed</a></nav>"}</header>
<main><h1>Archive</h1><ul class="archive">${rows.map(([id, date, text]) => `<li><a href="../issue/${esc(id)}/">${esc(day(`${date}T00:00:00Z`))}</a> <span>${esc(text)}</span></li>`).join("")}</ul></main>`
  }))
  put("api/archive", JSON.stringify(rows.map(([id]) => id).reverse()))
  put("api/issue/latest", JSON.stringify(latest))
  // Feed readers identify entries by address, so there is no feed until the site has one.
  if (base !== undefined) put("feed.xml", atom(editions, base))
  const top = base === undefined ? "/" : new URL(`${base}/`).pathname
  put("404.html", page({ title: "Not found", description: "No such page.", root: top, path: "/404", url: undefined, body: `<main><h1>No such page</h1><p><a href="${esc(top)}">Latest edition</a></p></main>` }))
  put("_headers", `/*
  Content-Security-Policy: default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
/api/*
  Content-Type: application/json; charset=utf-8
/feed.xml
  Content-Type: application/atom+xml; charset=utf-8
`)
  return files
}
