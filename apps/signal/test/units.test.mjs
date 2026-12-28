import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { auditIssue } from "../src/audit.mjs"
import { parseFeed, parsePage, parseXml } from "../src/feed.mjs"
import { choose, get, getPage, isPublicAddress, robotsAllow } from "../src/net.mjs"
import { passage } from "../src/edition.mjs"
import { diffText, htmlToText } from "../src/text.mjs"
import { readWatch } from "../src/watch.mjs"
import { atom, bench, day, URL_A } from "./helpers.mjs"

test("feeds: RSS, CDATA, namespaces, relative links, duplicate and missing keys", () => {
  const items = parseFeed(`<rss version="2.0" xmlns:content="c"><channel><title>no</title>
<item><title><![CDATA[A & <b>B</b>]]></title><link>/a?x=1&amp;y=2</link><guid isPermaLink="false">1</guid><pubDate>Mon, 05 Jan 2026 10:00:00 GMT</pubDate><description>short</description><content:encoded><![CDATA[<p>One</p><script>bad()</script><p>Two &amp; three</p>]]></content:encoded></item>
<item><title>dup</title><guid isPermaLink="false">1</guid></item><item><title>no key</title></item>
<item><title>js</title><link>javascript:alert(1)</link><guid isPermaLink="false">2</guid></item></channel></rss>`, "https://a.test/feed")
  assert.deepEqual(items, [
    { key: "1", title: "A & B", url: "https://a.test/a?x=1&y=2", published: "2026-01-05T10:00:00.000Z", updated: null, text: "One\nTwo & three" },
    { key: "2", title: "js", url: null, published: null, updated: null, text: "" }
  ])
})

test("documents that are not feeds are refused", () => {
  for (const [text, reason] of [["<!doctype html><html><head><meta charset=utf-8></head><body>x</body></html>", /serves a web page/], ["<!-- a --><html><head><meta></head>", /serves a web page/], ["", /not an RSS/], ["{}", /not an RSS/],
    ["<rss><channel><item>", /not closed/], ["<rss><a></b></rss>", /closes/],
    ["<!DOCTYPE x [<!ENTITY a \"b\">]><rss/>", /DTD refused/], ["<rss>" + "<a>".repeat(500), /too deeply/]]) {
    assert.throws(() => parseFeed(text, URL_A), reason)
  }
})

test("page text drops markup, scripts and hidden templates and keeps a stray <", () => {
  assert.equal(htmlToText("<p>1 < 2 &amp; <b title='>'>3</b></p><style>x</style><template>t</template><!-- c --><li>end"), "1 < 2 & 3\nend")
  assert.throws(() => parsePage("<body><div id=root></div></body>", "https://a.test/"), /without JavaScript/)
})

test("addresses: private, loopback, metadata, mapped and documentation ranges are refused", () => {
  for (const a of ["127.0.0.1", "10.1.1.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "2001:db8::1", "64:ff9b::7f00:1", "x"]) assert.equal(isPublicAddress(a), false, a)
  for (const a of ["1.1.1.1", "140.82.112.3", "2606:4700::1111"]) assert.equal(isPublicAddress(a), true, a)
})

test("requests to unsafe addresses never leave", async () => {
  await assert.rejects(get("http://example.com/"), /use https/)
  await assert.rejects(get("https://127.0.0.1/"), /not a public address/)
  await assert.rejects(get("https://[::1]/"), /not a public address/)
  await assert.rejects(get("https://localhost/"), /not a public address/)
  await assert.rejects(get("https://user:pw@example.com/"), /credentials/)
})

test("robots.txt: longest match, own group, wildcards, end anchor", () => {
  const all = "User-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.pdf$\n"
  assert.equal(robotsAllow(all, "/pricing"), true)
  assert.equal(robotsAllow(all, "/private/x"), false)
  assert.equal(robotsAllow(all, "/private/open/x"), true)
  assert.equal(robotsAllow(all, "/a/b.pdf"), false)
  assert.equal(robotsAllow(all, "/a/b.pdf?x"), true)
  assert.equal(robotsAllow("User-agent: *\nDisallow: /\n\nUser-agent: SmithersSignal\nDisallow:\n", "/x"), true)
  assert.equal(robotsAllow("User-agent: other\nUser-agent: *\nDisallow: / # all", "/x"), false)
  assert.equal(robotsAllow("", "/x"), true)
})

test("a diff rebuilds both sides", () => {
  const before = "Pro is $20.\nTeam is $40.\nEnds."
  const after = "Pro is $25.\nTeam is $40.\nNew line.\nEnds."
  const parts = diffText(before, after)
  const side = (drop) => parts.filter((p) => p.op !== drop).map((p) => p.text).join("").replace(/\n+/g, "\n").trim()
  assert.equal(side("add"), before)
  assert.equal(side("del"), after)
})

test("watch lists: each mistake names the source and the fix", () => {
  const ok = { id: "a", name: "A", kind: "feed", role: "publisher", url: "https://a.test/" }
  const read = (source) => () => readWatch(JSON.stringify({ sources: [source] }), "w")
  assert.throws(() => readWatch("{", "w"), /w is not JSON/)
  assert.throws(() => readWatch("{}", "w"), /lists no sources/)
  assert.throws(read({ ...ok, id: "../x" }), /source 1: "id"/)
  assert.throws(read({ ...ok, kind: "rss" }), /"kind" is one of feed, page/)
  assert.throws(read({ ...ok, role: "news" }), /"role" is one of/)
  assert.throws(read({ ...ok, url: "http://a.test" }), /https/)
  assert.throws(() => readWatch(JSON.stringify({ sources: [ok, ok] }), "w"), /appears twice/)
})

test("add: a repository, a page that names its feed, a page without one, and a repeat", async (t) => {
  const b = bench(t)
  b.pages.set("https://github.com/acme/widget/releases.atom", atom([{ id: "1" }]))
  assert.match((await b.run("add", "github.com/acme/widget")).out, /Watching widget: 1 item in its feed[\s\S]*not the built-in one/)
  assert.match((await b.run("add", "https://github.com/acme/widget/")).out, /Already watching widget/)
  b.pages.set("https://blog.test/", "<html><head><link rel=\"alternate\" type=\"application/atom+xml\" href=\"/gone.xml\"><link rel=\"alternate\" type=\"application/rss+xml\" href=\"/f.xml?a=1&amp;b=2\"></head><body>hi</body></html>")
  b.pages.set("https://blog.test/f.xml?a=1&b=2", atom([{ id: "1" }, { id: "2" }]))
  assert.match((await b.run("add", "blog.test")).out, /Watching blog\.test: 2 items/)
  b.pages.set("https://shop.test/pricing", `<html><head><title>Shop pricing</title></head><body><main>${"Pro costs $20 a month. ".repeat(4)}</main></body></html>`)
  assert.match((await b.run("add", "https://shop.test/pricing")).out, /Watching Shop pricing: the page text/)
  const { sources } = JSON.parse(readFileSync(b.watch, "utf8"))
  assert.deepEqual(sources.map((s) => [s.id, s.kind]), [["widget", "feed"], ["blog-test", "feed"], ["shop-pricing", "page"]])
  assert.equal((await b.run("look")).code, 0)
})

test("a hostile source cannot put markup in the site or control codes in the terminal", async (t) => {
  const b = bench(t, [{ id: "a", name: "<img src=x onerror=alert(1)>", kind: "feed", role: "publisher", url: URL_A }])
  writeFileSync(b.watch, JSON.stringify({ title: "</title><script>1</script>", sources: b.list }))
  b.pages.set(URL_A, atom([{ id: "1", date: day(9), title: "\"><script>alert(1)</script>\u001b[2J\u202e", url: "javascript:alert(1)", text: "&lt;script&gt;alert(2)&lt;/script&gt; \u001b]0;x\u0007" }]))
  await b.edition(day(10))
  await b.run("correct", "2026-01-10", "</p><script>3</script>")
  const out = join(b.dir, "site")
  assert.match((await b.run("site", out, "--url", "https://s.test")).out, /Wrote \d+ files/)
  for (const file of readdirSync(out, { recursive: true }).filter((n) => /\.(html|xml)$/.test(n))) {
    const text = readFileSync(join(out, file), "utf8")
    assert.doesNotMatch(text, /<script|<img|javascript:|\u001b|\u202e/i, file)
  }
  const { out: shown } = await b.run("read", "--all")
  assert.doesNotMatch(shown, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/)
  assert.match(shown, /Correction, 2026-01-10/)
})

test("the site keeps every address of the first version", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, atom([{ id: "1", date: day(9) }]))
  await b.edition(day(10))
  const legacy = mkdtempSync(join(tmpdir(), "legacy-"))
  t.after(() => rmSync(legacy, { recursive: true, force: true }))
  writeFileSync(join(legacy, "2025-12-06.json"), JSON.stringify(old))
  const out = join(b.dir, "site")
  await b.run("site", out, "--legacy", legacy, "--url", "https://signal.example/")
  const read = (path) => readFileSync(join(out, path), "utf8")
  assert.deepEqual(JSON.parse(read("api/archive")), ["2025-12-06", "2026-01-10"])
  assert.equal(JSON.parse(read("api/issue/latest")).id, "2026-01-10")
  assert.deepEqual(JSON.parse(read("api/issue/2025-12-06")), old)
  assert.match(read("feed.xml"), /<id>https:\/\/signal\.example\/issue\/2026-01-10\/<\/id>/)
  assert.match(read("issue/2025-12-06/index.html"), /Correction[\s\S]*shared link was labeled a primary source/)
})

const old = {
  version: 1, date: "2025-12-06", window: { start: "2025-12-05T12:00:00Z", end: "2025-12-06T12:00:00Z" },
  brief: [{ headline: "Something hap...", text: "Something happened (SRC-001)." }],
  stories: [{ id: "SRC-007", headline: "5x better", dek: "Same.", whyItMatters: "Same.", whatHappened: "Tests demonstrate 5x (SRC-007).",
    sources: [{ id: "hn-claude", name: "hn-claude", url: "https://news.test/2025/11/02/story", primary: true }] }],
  coverage: { sourcesChecked: [{ id: "reddit", ok: false, error: "HTML" }, { id: "hn", ok: true }] }
}

test("the audit finds each fault of the first version", () => {
  assert.deepEqual(auditIssue(old).map((f) => f.rule).sort(), ["brief-without-source", "headline-cut-off", "internal-id-in-copy", "internal-id-in-copy", "link-called-primary", "old-page-as-new", "same-sentence-twice", "source-not-read"])
})

test("the program explains wrong use with status 2 and missing data with status 1", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "signal-cli-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const cli = (...args) => spawnSync(process.execPath, [new URL("../signal.mjs", import.meta.url).pathname, ...args], { cwd, encoding: "utf8" })
  for (const [args, status, text] of [[["--help"], 0, "signal add <url>"], [["bogus"], 2, "no command \"bogus\""], [["add"], 2, "needs an argument"], [["--bogus"], 2, "Unknown option"], [["read"], 1, "no edition yet; run signal"], [["read", "../../etc/passwd"], 1, "no edition ../../etc/passwd"], [["edition"], 1, "nothing read yet; run signal look"], [["look", "--watch", "none.json"], 1, "does not exist"], [["audit", "none.json"], 1, "no such file"]]) {
    const r = cli(...args)
    assert.equal(r.status, status, `${args}: ${r.stderr}`)
    assert.ok((r.stdout + r.stderr).includes(text), `${args}: ${r.stdout}${r.stderr}`)
  }
})

test("test releases fold into one row and cannot push out a real release", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, atom([...Array.from({ length: 8 }, (_, i) => ({ id: `0.9.0-alpha.${8 - i}`, date: day(9, 20 - i), text: `Release 0.9.0-alpha.${8 - i}` })), { id: "v0.8.0", date: day(8), text: "Adds a thing." }]))
  await b.edition(day(10))
  const { out } = await b.run("read")
  assert.match(out, /2026-01-08 {2}v0\.8\.0/)
  assert.match(out, /8 test releases, latest 0\.9\.0-alpha\.8/)
  assert.equal((await b.run("read", "--all")).out.match(/alpha/g).length >= 8, true)
  const site = join(b.dir, "site")
  await b.run("site", site)
  const html = readFileSync(join(site, "index.html"), "utf8")
  assert.match(html, /<q [^>]*>Adds a thing\.<\/q>/)
  assert.doesNotMatch(html, /<q [^>]*>Release 0\.9/)
})

test("a stray quote in a tag does not hide the rest of the page, which would read as an edit", () => {
  assert.equal(htmlToText("<p>Ship 2.0 on Friday.</p><a title=it's>details</a><p>Now Monday.</p>"), "Ship 2.0 on Friday.\ndetails\nNow Monday.")
  assert.equal(htmlToText("<a title = 'a > b' href=\"x>y\">ok</a>"), "ok")
})

test("hostile documents parse in time that grows with their length", () => {
  const started = performance.now()
  assert.throws(() => parsePage("<main>".repeat(200_000), "https://a.test/"))
  assert.throws(() => parsePage("<title>".repeat(200_000), "https://a.test/"))
  htmlToText("<svg></svg>".repeat(200_000))
  parseXml(`<rss><channel>${`<item ${"a".repeat(60_000)}></item>`.repeat(20)}</channel></rss>`)
  assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`)
})

test("robots.txt is asked before a page is added and at every redirect", async (t) => {
  const b = bench(t)
  b.pages.set("https://a.test/robots.txt", "User-agent: *\nDisallow: /private\n")
  b.pages.set("https://a.test/private", `<html><title>Private</title><body>${"words ".repeat(20)}</body></html>`)
  await assert.rejects(b.run("add", "https://a.test/private"), /robots\.txt asks programs not to read this page/)
  const redirecting = async (url, { hop } = {}) => {
    if (url.endsWith("/robots.txt")) return { status: 200, body: Buffer.from("User-agent: *\nDisallow: /private\n") }
    await hop("https://a.test/news")
    await hop("https://a.test/private")
    assert.fail("followed a redirect to a refused page")
  }
  await assert.rejects(getPage("https://a.test/news", {}, redirecting), /robots\.txt/)
})

test("text from a source cannot reach the terminal with control codes through errors or names", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, "<rss><channel><item></\u001b[31mx></item></channel></rss>")
  b.pages.set("https://p.test/", `<title>&#27;[2JShop</title><body>${"words ".repeat(20)}</body>`)
  assert.doesNotMatch((await b.run("look")).out, /\u001b/)
  assert.doesNotMatch((await b.run("add", "p.test")).out, /\u001b/)
})

test("an old issue's own date cannot place files outside the site", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, atom([{ id: "1" }]))
  await b.edition(day(10))
  writeFileSync(join(b.dir, "2025-12-06.json"), JSON.stringify({ ...old, date: "../../escaped" }))
  await b.run("site", join(b.dir, "site"), "--legacy", b.dir)
  assert.ok(!readdirSync(b.dir).includes("escaped"))
})

test("a name that answers with any private address is refused", () => {
  const [open, inner] = [{ address: "1.1.1.1", family: 4 }, { address: "10.0.0.1", family: 4 }]
  assert.equal(choose("a.test", [open]), open)
  for (const answers of [[], [inner], [open, inner], [inner, open]]) assert.throws(() => choose("a.test", answers), /not a public address/)
})

test("a site without an address has no feed and links to none; an old issue cannot carry a script link", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, atom([{ id: "1" }]))
  await b.edition(day(10))
  writeFileSync(join(b.dir, "2025-12-06.json"), JSON.stringify({ ...old, stories: [{ ...old.stories[0], sources: [{ ...old.stories[0].sources[0], url: "javascript:alert(1)" }] }] }))
  const out = join(b.dir, "site")
  await b.run("site", out, "--legacy", b.dir)
  assert.ok(!readdirSync(out).includes("feed.xml"))
  for (const page of ["index.html", "archive/index.html", "issue/2025-12-06/index.html"]) assert.doesNotMatch(readFileSync(join(out, page), "utf8"), /"(?:\.\.?\/)+feed\.xml|javascript:/)
})

test("text says what the item says now: struck text is dropped and source line breaks are spaces", () => {
  assert.equal(htmlToText("<p>Upgrade is not\n  safe.</p><p><s>Limit is 10.</s> <span>Limit is 20.</span> <del>Gone.</del></p>"), "Upgrade is not safe.\nLimit is 20.")
  assert.equal(htmlToText("<p>A</p><pre>one\ntwo</pre><p>b\nc</p>"), "A\none\ntwo\nb c")
  assert.equal(htmlToText("one\ntwo"), "one\ntwo")
  assert.equal(htmlToText("<p>Kept <s>open. <b>All</b> of it.</p>"), "Kept open. All of it.")
})

test("a passage starts at the start of a wrapped sentence", () => {
  assert.equal(passage("Upgrade is not\nsafe on Windows."), "Upgrade is not\nsafe on Windows.")
  assert.equal(passage("What's Changed\nSafe on Windows now."), "Safe on Windows now.")
})

test("a quote that leaves out the rest of an item says so", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, atom([{ id: "long", date: day(9), text: `Limits rise today. ${"More words follow here. ".repeat(40)}Not on Windows.` }, { id: "short", date: day(9), text: "Limits rise for everyone today." }]))
  await b.run("look")
  const { entries } = JSON.parse((await b.run("edition", "--json")).out)
  assert.deepEqual(entries.map((e) => [e.title, e.cut]).sort(), [["long", true], ["short", false]])
  assert.match((await b.run("read", "--all")).out, /here\. …\n[\s\S]*everyone today\.\n/)
  await b.run("site", join(b.dir, "site"))
  assert.match(readFileSync(join(b.dir, "site", "index.html"), "utf8"), /follow here\. …<\/q>[\s\S]*everyone today\.<\/q>/)
})

test("a lock whose process number was reused gives way after an hour", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, atom([{ id: "1" }]))
  mkdirSync(b.record)
  const lock = join(b.record, "lock")
  writeFileSync(lock, String(process.ppid))
  await assert.rejects(b.run("look"), /another signal run/)
  utimesSync(lock, new Date(), new Date(Date.now() - 3_700_000))
  assert.equal((await b.run("look")).code, 0)
})

test("add saves only a source the next run can read, and commands that print no JSON say so", async (t) => {
  const b = bench(t)
  b.pages.set("https://p.test/", `<html><head><title>\u0001</title></head><body>${"words ".repeat(20)}</body></html>`)
  assert.match((await b.run("add", "https://p.test/")).out, /^Watching p\.test: /)
  assert.deepEqual(JSON.parse((await b.run("look", "--json")).out), [{ source: "p-test", status: "read" }])
  await assert.rejects(b.run("verify", "--json"), /signal verify does not print JSON/)
})

test("text held as elements keeps its word order, and named characters are decoded", () => {
  const feed = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>1</id><title type="xhtml"><div>A <b>bold</b> title</div></title><content type="xhtml"><div><p>Keep <del>old</del> new <i>caf&#233;</i> text.</p><p>Second&#160;line &amp; more.</p></div></content></entry></feed>`
  assert.deepEqual(parseFeed(feed, URL_A).map(({ title, text }) => [title, text]), [["A bold title", "Keep new café text.\nSecond line & more."]])
  assert.equal(htmlToText("Caf&eacute; &Uuml;ber &yuml; &frac12; &nosuch;"), "Café Über ÿ ½ &nosuch;")
})

test("the summary, the strip, the feed and hidden links say what the edition holds", async (t) => {
  const b = bench(t, [{ id: "a", name: "Acme", kind: "feed", role: "publisher", url: URL_A }, { id: "hn", name: "HN", kind: "feed", role: "pointer", url: "https://hn.test/" }])
  const site = join(b.dir, "site")
  const file = (path) => readFileSync(join(site, path), "utf8")
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set(URL_A, atom([{ id: "1", date: day(9), text: "Limit is 10." }]))
  b.pages.set("https://hn.test/", atom(Array.from({ length: 7 }, (_, i) => ({ id: `link${i}`, date: day(9) }))))
  await b.edition(day(10))
  assert.match((await b.run("read")).out, /link0\n[\s\S]*link4\n[\s\S]* {2}2 more\n[\s\S]*signal read 2026-01-10 --all/)
  b.pages.set(URL_A, atom([{ id: "2", date: day(10, 13) }, { id: "1", date: day(9), text: "Limit is 10." }]))
  b.at(day(10, 14))
  await b.run("look")
  b.pages.set(URL_A, 503)
  b.pages.set("https://hn.test/", 503)
  b.at(day(10, 15))
  await b.run("look")
  const { entries } = JSON.parse((await b.run("edition", "--preview", "--json")).out)
  const picks = join(b.dir, "picks.json")
  writeFileSync(picks, JSON.stringify({ picks: [{ entry: entries[0].id, quote: "Text of 2." }] }))
  assert.match((await b.run("edition", "--picks", picks)).out, /Read 0 of 2 sources, and 2 more until they stopped answering\. 1 new\./)
  await b.run("site", site, "--url", "https://s.test/signal/")
  for (const id of ["2026-01-10", "2026-01-10-2"]) assert.match(file(`issue/${id}/index.html`), new RegExp(`issue/${id}/" title="[^"]*" aria-current="page"`))
  const levels = [...file("index.html").matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]))
  assert.ok(levels.every((level, i) => i === 0 || level - levels[i - 1] <= 1), String(levels))
  assert.match(file("404.html"), /href="\/signal\/signal\.css"[\s\S]*<a href="\/signal\/">/)
  assert.ok(!file("feed.xml").includes(`<updated>${day(12)}`))
  b.at(day(12))
  await b.run("correct", "2026-01-10", "The limit is 20.")
  await b.run("site", site, "--url", "https://s.test/signal/")
  assert.equal(file("feed.xml").split(`<updated>${day(12)}</updated>`).length, 3, "the corrected entry and the feed itself")
})

test("words from another site are credited to that site, and add follows a permanent move", async (t) => {
  const page = `<html><head><title>Pricing</title></head><body>${"The plan costs $20. ".repeat(4)}</body></html>`
  const b = bench(t, [{ id: "p", name: "Old Co", kind: "page", role: "publisher", url: "https://old.test/pricing" }])
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set("https://old.test/pricing", page)
  await b.edition(day(10))
  b.pages.set("https://old.test/pricing", { body: page.replaceAll("$20", "$30"), url: "https://new.test/pricing", moved: true })
  const e = await b.edition(day(11))
  assert.equal(e.coverage[0].answered, "https://new.test/pricing")
  assert.match((await b.run("read")).out, /Old Co\. The words come from https:\/\/new\.test\/pricing, where\s+https:\/\/old\.test\/pricing now leads\./)
  const site = join(b.dir, "site")
  await b.run("site", site)
  assert.match(readFileSync(join(site, "index.html"), "utf8"), /Read somewhere else[\s\S]*<dt>From<\/dt><dd><a href="https:\/\/new\.test\/pricing">/)
  assert.equal((await b.run("verify")).code, 0)
  b.pages.set("https://old.test/pricing", { body: page, url: "https://www.old.test/pricing", moved: true })
  assert.equal((await b.edition(day(12))).coverage[0].answered, undefined, "the same site with www")

  for (const [moved, wanted] of [[true, "https://new.test/pricing"], [false, "https://old.test/pricing"]]) {
    const c = bench(t)
    c.pages.set("https://old.test/pricing", { body: page, url: "https://new.test/pricing", moved })
    const { out } = await c.run("add", "old.test/pricing")
    assert.equal(/old\.test\/pricing has moved to https:\/\/new\.test\/pricing\./.test(out), moved)
    assert.equal(JSON.parse(readFileSync(c.watch, "utf8")).sources[0].url, wanted)
  }
})

test("a moved address is one watch, obeys the robots.txt of where it leads, and is named beside other notices", async (t) => {
  const page = `<html><head><title>Pricing</title></head><body>${"The plan costs $20. ".repeat(4)}</body></html>`
  const b = bench(t, [{ id: "p", name: "Old Co", kind: "page", role: "publisher", url: "https://old.test/pricing" }])
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set("https://old.test/pricing", { body: page, url: "https://new.test/pricing", moved: true })
  assert.match((await b.run("add", "old.test/pricing")).out, /^Already watching Old Co\. It has moved to https:\/\/new\.test\/pricing; change its "url" in .*signal\.json$/)
  assert.equal(JSON.parse(readFileSync(b.watch, "utf8")).sources.length, 1)
  b.pages.set("https://new.test/robots.txt", "User-agent: *\nDisallow: /private\n")
  b.pages.set("https://third.test/pricing", { body: page, url: "https://new.test/private", moved: false })
  await assert.rejects(b.run("add", "third.test/pricing"), /robots\.txt asks programs not to read this page/)

  const c = bench(t)
  writeFileSync(c.watch, JSON.stringify({ sources: c.list }))
  const feed = (url, ...items) => c.pages.set(URL_A, { body: atom(items), url })
  feed(URL_A, { id: "1", date: day(9) }, { id: "2", date: day(9) })
  await c.edition(day(10))
  feed("https://new.test/f", { id: "3", date: day(2) }, { id: "4", date: day(2) })
  await c.edition(day(11))
  assert.match((await c.run("read")).out.replace(/\s+/g, " "), /replaced or emptied its whole list.* The words come from https:\/\/new\.test\/f/)
  await c.run("site", join(c.dir, "site"))
  assert.match(readFileSync(join(c.dir, "site", "index.html"), "utf8"), /Not fully read[\s\S]*Replaced or emptied[^<]*<a href="https:\/\/new\.test\/f">/)
})

test("a receipt names the look that produced its entry, not an earlier one with the same bytes", async (t) => {
  const b = bench(t)
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  for (const [n, text, url] of [[10, "Limit is 5.", URL_A], [11, "Limit is 10.", "https://new.test/f"], [12, "Limit is 20.", URL_A], [13, "Limit is 10.", URL_A]]) {
    b.pages.set(URL_A, { body: atom([{ id: "1", date: day(9), text }]), url })
    b.at(day(n))
    await b.run("look")
    if (n === 10) await b.run("edition")
  }
  await b.run("edition")
  await b.run("site", join(b.dir, "site"))
  assert.match(readFileSync(join(b.dir, "site", "index.html"), "utf8"), /<dt>From<\/dt><dd><a href="https:\/\/a\.test\/feed\.xml">/)
})
