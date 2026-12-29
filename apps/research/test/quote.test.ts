import assert from "node:assert/strict"
import { test } from "node:test"
import { passageLink } from "../src/view.ts"
import { judge, publicUrl } from "../src/pages.ts"
import { contains, pageText, quotable } from "../src/quote.ts"

const quote = "The free plan includes 1,000,000 messages per month."

test("a quote matches through differences that carry no meaning", () => {
  for (
    const page of [
      `<p>${quote}</p>`,
      "<p>The <b>free plan</b> includes 1,000,000 <a href='/m'>messages</a> per month.</p>",
      "<p>The free plan\n   includes&nbsp;1,000,000 messages[12] per month .</p>",
      "<p>THE FREE PLAN includes 1,000,000 mes\u00adsages per month.</p>",
      "<script>var a = '<p>'</script><p title=\"a > b\">The free plan includes 1,000,000 messages per month.</p>",
      "<!-- <p> --><div>The free plan includes</div><div>1,000,000 messages per month.</div>"
    ]
  ) assert.equal(contains(pageText(page), quote), true, page)
  assert.equal(contains("It isn\u2019t \u201cfree\u201d \u2014 the o\ufb03ce pays", "It isn't \"free\" - the office pays"), true)
  assert.equal(contains("alpha beta gamma delta and then much later epsilon zeta eta theta", "alpha beta gamma delta ... epsilon zeta eta theta"), true)
})

test("a quote copied from a Markdown copy of the page matches the page", () => {
  // Passages from the first live pass. Researchers often read a Markdown rendering, and the site serves HTML.
  for (
    const [page, copied] of [
      [
        "<p>Each check records page-level results as <code>same</code>, <code>new</code>, <code>changed</code>, <code>removed</code>, or <code>error</code>.</p>",
        "Each check records page-level results as `same`, `new`, `changed`, `removed`, or `error`."
      ],
      [
        "<p>Every completed run returns newly discovered pages in <code>output.results</code>. Exa also</p>",
        "Every completed run returns newly discovered pages in `output.results`."
      ],
      ["<p>See <a href='/m'>the monitor guide</a> for <b>all five</b> event types.</p>", "See [the monitor guide](https://a.example/m) for **all five** event types."],
      ["<table><tr><td>Free plan</td><td>one million</td><td>per month</td></tr></table>", "| Free plan | one million | per month |"],
      ["<p>The changed_output field holds the changes.</p>", "The changed\\_output field holds the changes."],
      [
        "However, none of the tools covered the whole living review workflow while at the same time providing validation.",
        "none of the tools covered the whole living review workflow."
      ]
    ] as const
  ) assert.equal(contains(pageText(page), copied), true, copied)
  assert.equal(contains("The previous_output field holds the changes.", "The changed\\_output field holds the changes."), false)
})

test("a quote does not match when a word, a number or the order changed", () => {
  for (
    const page of [
      "The free plan includes 250,000 messages per month.",
      "The free plan includes 1,000,000 messages per year.",
      "The free plan excludes 1,000,000 messages per month.",
      "messages per month. The free plan includes 1,000,000",
      ""
    ]
  ) assert.equal(contains(page, quote), false, page)
  assert.equal(contains("epsilon zeta eta theta alpha beta gamma delta", "alpha beta gamma delta ... epsilon zeta eta theta"), false)
})

test("a quote does not match part of a longer number or word", () => {
  for (
    const [page, copied] of [
      ["The free plan includes 1,000,000,000 messages.", "The free plan includes 1,000,000."],
      ["The free plan includes 1,000,000.5 credits.", "The free plan includes 1,000,000."],
      ["Accounts get 15 requests per second for free.", "5 requests per second for free"],
      ["It allows 1,000,000 messages for each account.", "000,000 messages for each account"],
      ["The reunited teams share one common free plan", "united teams share one common free plan"]
    ] as const
  ) assert.equal(contains(page, copied), false, copied)
  // A longer number earlier on the page does not hide the exact one after it.
  assert.equal(contains("It sends 15 requests per second. It gets 5 requests per second.", "5 requests per second"), true)
  assert.equal(contains("The plan costs $5. The plan includes 1,000,000.", "The plan includes 1,000,000"), true)
})

test("markup from real sites does not hide a quote", () => {
  for (
    const [page, copied] of [
      ["<p>See Python and run the build &rarr; deploy</p>", "See [Python](https://en.wikipedia.org/wiki/Python_(language) \"Python\") and run the build \u2192 deploy"],
      ["<p>Use it when x &le; 10 and the caf&eacute; is open</p>", "Use it when x \u2264 10 and the caf\u00e9 is open"],
      ["<a href=/faq title=Don't>Guide</a><p>The free plan includes 1,000,000 messages.</p><p>Don't panic.</p>", "The free plan includes 1,000,000 messages."],
      ["<p>All five event types are documented in changed_output.</p>", "_All five_ event types are __documented__ in changed_output."]
    ] as const
  ) assert.equal(contains(pageText(page), copied), true, copied)
})

test("a table row and lines of a data file can be quoted", () => {
  const table = pageText("<table><tr><th>Release</th><th>Status</th><th>End</th></tr><tr><td>v24</td><td>Active LTS</td><td>Apr 30, 2028</td></tr>" +
    "<tr><td>v22</td><td>Maintenance LTS</td><td>Apr 30, 2027</td></tr></table>")
  assert.equal(contains(table, "| v24 | Active LTS | Apr 30, 2028 |"), true)
  assert.equal(contains(table, "v24 Active LTS Apr 30, 2027"), false, "cells of two rows must not join")
  // The source file of the Node.js release table, which a researcher sees rendered.
  assert.equal(contains("| [24.x][] | **Maintenance LTS** | [Krypton][] | 2025-05-06 |", "24.x | Maintenance LTS | Krypton | 2025-05-06"), true)
  const data = "{\n  \"v24\": {\n    \"start\": \"2025-05-06\",\n    \"end\": \"2028-04-30\"\n  }\n}"
  assert.equal(contains(data, "\"v24\": { \"start\": \"2025-05-06\", \"end\": \"2028-04-30\" }"), true)
  assert.equal(contains(data, "\"v24\": {\"start\": \"2025-05-06\", \"end\": \"2028-04-30\"}"), true)
  assert.equal(contains(data, "\"v24\": { \"start\": \"2025-05-06\", \"end\": \"2029-04-30\" }"), false)
})

test("text a reader cannot see does not count as the page", () => {
  for (
    const hidden of [
      `<script>${quote}</script>`,
      `<style>${quote}</style>`,
      `<!-- ${quote} -->`,
      `<noscript>${quote}</noscript>`,
      `<p title="${quote}">x</p>`,
      `<script>${quote}`
    ]
  ) assert.equal(contains(pageText(hidden), quote), false, hidden)
})

test("fragments that appear by chance are not evidence", () => {
  for (const short of ["per month", "yes", "", "...", "1,000,000 messages", "The free plan ... includes 1,000,000 messages"]) {
    assert.equal(quotable(short), false, short)
    assert.equal(contains(quote, short), false, short)
  }
})

test("a script without spaces between words can be quoted", () => {
  const text = "無料プランには毎月百万件のメッセージが含まれます。上限を超えると拒否されます。"
  assert.equal(contains(pageText(`<p>無料プランには毎月<b>百万件</b>の\n    メッセージが含まれます。</p>`), text.slice(0, 25)), true)
  assert.equal(contains(text, "無料プランには毎月十万件のメッセージが含まれます。"), false)
  assert.equal(quotable("無料プラン"), false)
})

test("only a page that was read in full can say that a quote is missing", () => {
  const long = "Other text about the plan. ".repeat(40)
  assert.equal(judge({ kind: "text", text: long, cut: false }, quote).status, "missing")
  assert.equal(judge({ kind: "text", text: long + quote, cut: true }, quote).status, "found")
  assert.equal(judge({ kind: "text", text: long, cut: true }, quote).status, "unread")
  assert.equal(judge({ kind: "text", text: "Checking your browser", cut: false }, quote).status, "unread")
  assert.equal(judge({ kind: "unread", note: "HTTP 403" }, quote).status, "unread")
  const garbled = `${long} Caf\ufffd pricing includes one million messages.`
  assert.equal(judge({ kind: "text", text: garbled, cut: false }, "Caf\u00e9 pricing includes one million messages").status, "unread")
  assert.equal(judge({ kind: "text", text: garbled, cut: false }, quote).status, "missing")
  assert.equal(judge({ kind: "gone", note: "HTTP 404" }, quote).status, "gone")
})

test("the page reader only visits public HTTPS origins", () => {
  for (
    const bad of [
      "http://example.com/",
      "https://localhost/",
      "https://a.localhost/",
      "https://127.0.0.1/",
      "https://2130706433/",
      "https://0x7f.1/",
      "https://[::1]/",
      "https://169.254.169.254/latest",
      "https://metadata.google.internal/",
      "https://metadata.google.internal./",
      "https://user:pass@example.com/",
      "https://example.com:8443/",
      "https://printer.local/",
      "https://router/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not a url"
    ]
  ) assert.equal(publicUrl(bad), undefined, bad)
  assert.equal(publicUrl("https://example.com/a#b")?.href, "https://example.com/a")
  assert.equal(publicUrl("/next", "https://example.com/a")?.href, "https://example.com/next")
  assert.equal(publicUrl("//10.0.0.1/", "https://example.com/a"), undefined)
})

test("generated pages: the quote is found when present, and a one-word edit always loses it", () => {
  let seed = 20261228
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return (seed >>> 8) % n
  }
  const vocabulary = "queue plan message month limit free paid region retry worker store index token cache quota".split(" ")
  const wrap = [(w: string) => w, (w: string) => `<b>${w}</b>`, (w: string) => `<a href="?a=1&b='>'">${w}</a>`, (w: string) => `${w}&nbsp;`]
  for (let round = 0; round < 3000; round++) {
    const words = Array.from({ length: 6 + random(10) }, () => vocabulary[random(vocabulary.length)]! + random(100))
    const noise = () => Array.from({ length: random(30) }, () => vocabulary[random(vocabulary.length)]).join(" ")
    const render = (list: readonly string[]) => `<p>${noise()}</p><p>${list.map((w) => wrap[random(wrap.length)]!(w)).join(" ")}</p><p>${noise()}</p>`
    assert.equal(contains(pageText(render(words)), words.join(" ")), true)
    const edited = [...words]
    edited[random(words.length)] = "changed"
    assert.equal(contains(pageText(render(edited)), words.join(" ")), false)
  }
})

test("hostile markup is read in linear time", () => {
  const n = 400_000
  for (const part of ["<b>", "<b x=1>", "<", "<a '", "<a \"", "<!--", "<script>", "<a href='\">", "&#x", "</", "[1", " ", "<a>'", "[a](", "[", "`", "*", " |"]) {
    // Processor time, so that a busy machine cannot fail the test.
    const started = process.cpuUsage()
    // A lone character at the far end must not make every tag before it search the whole document.
    for (const end of ["", "'", "\"", ">", "-->", "</script>", ")", "]"]) contains(pageText(part.repeat(Math.ceil(n / part.length)) + end), quote)
    const ms = process.cpuUsage(started).user / 1000
    assert.ok(ms < 6000, `${JSON.stringify(part)} took ${ms} ms`)
  }
})

test("a link to a passage survives broken text and brackets in the address", () => {
  const source = { url: "https://acme.example/a](x)[b", status: "found", quote: "half \ud83d of a pair in this quote" } as never
  assert.match(passageLink(source), /%EF%BF%BD/)
})
