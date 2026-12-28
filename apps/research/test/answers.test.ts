import { Response } from "miniflare"
import assert from "node:assert/strict"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { before, test } from "node:test"
import { question as demoQuestion, scripted } from "../local/demo.ts"
import { bundle, reply, start, type Wire } from "../local/host.ts"

/** The real Worker in workerd. Only the network is scripted. */
let worker: string
before(async () => {
  worker = await bundle()
})

const body = (text: string) =>
  new Response(`<html><body><p>${"Unrelated text about plans and queues. ".repeat(20)}</p>${text}</body></html>`, {
    headers: { "content-type": "text/html" }
  })

interface Turn {
  readonly finding?: { readonly claim: string; readonly url: string; readonly quote?: string | null }
  readonly answers?: readonly unknown[]
  readonly pages?: Readonly<Record<string, () => Response>>
  readonly decision?: "direct" | "finish"
  readonly brief?: string
  readonly summary?: string
  /** Never answers a search, as if the process were stopped while waiting. */
  readonly hang?: boolean
}

const campaign = async (turns: readonly Turn[], options: { directory?: string; revisitDays?: number; first?: number; stallMs?: number } = {}) => {
  let at = (options.first ?? 0) - 1
  let calls = { plan: 0, search: 0, review: 0, answer: 0, pages: 0 }
  const host = await start({
    question: "What does the free plan include?",
    researchers: 5,
    worker,
    ...options,
    outbound: async (request) => {
      const turn = turns[at] ?? {}
      const url = new URL(request.url)
      if (url.hostname !== "api.openai.com") {
        calls.pages++
        return turn.pages?.[url.href]?.() ?? new Response("Not found", { status: 404 })
      }
      const wire = await request.json() as Wire
      const { index } = JSON.parse(wire.input[0]!.content[0]!.text)
      if (wire.instructions.includes("research planner. Design")) {
        calls.plan++
        return reply(JSON.stringify({ briefs: [turn.brief ?? `Question ${at}`] }))
      }
      if (wire.tools) {
        calls.search++
        if (turn.hang) await new Promise(() => {})
        return reply(JSON.stringify({
          findings: index === 0 && turn.finding ? [{ evidence: "Seen.", relevance: 5, strength: 5, ...turn.finding }] : []
        }))
      }
      if (wire.instructions.includes("current answer to one standing question")) {
        const given = (turn.answers ?? [])[calls.answer++] ?? {}
        return reply(JSON.stringify(typeof given === "function" ? given(JSON.parse(wire.input[0]!.content[0]!.text).input) : given))
      }
      calls.review++
      return reply(JSON.stringify({
        summary: turn.summary ?? "Reviewed.",
        decision: turn.decision ?? "direct",
        reason: "Because.",
        priority: 3,
        children: []
      }))
    }
  })
  return {
    ...host,
    next: async () => {
      at++
      calls = { plan: 0, search: 0, review: 0, answer: 0, pages: 0 }
      const { answer, report } = await host.pass((at + 1) * 1000)
      assert.ok(answer, `pass ${at + 1} did not finish: ${JSON.stringify(report.rounds[0])}`)
      return { answer, report, calls }
    }
  }
}

const pricing = "https://acme.example/pricing"
const quote = "The free plan includes one million messages."
const first: Turn = {
  finding: { claim: "One million messages.", url: pricing, quote },
  pages: { [pricing]: () => body(quote) },
  answers: [{ answer: "One million messages [1].", because: [1], reason: "The pricing page says so." }]
}

test("the demo finds an answer, holds it, then changes it and names both sources", { timeout: 60_000 }, async (t) => {
  let turn = 0
  const host = await start({ question: demoQuestion, researchers: 5, revisitDays: 0, worker, outbound: scripted(() => turn) })
  t.after(() => host.dispose())
  const outcomes: string[] = []
  for (turn = 1; turn <= 3; turn++) outcomes.push((await host.pass(turn * 1000)).answer!.outcome)
  assert.deepEqual(outcomes, ["first", "held", "changed"])
  const report = await host.read()
  assert.deepEqual(report.answers[0]!.because, [4, 1])
  assert.deepEqual(report.answer, { ...report.answer!, cites: [4], lost: [] })
  assert.deepEqual(report.totals, { findings: 4, found: 2, missing: 2, unread: 0, unquoted: 0 })
  assert.deepEqual(report.sources.map(({ id, status }) => [id, status]), [[1, "missing"], [4, "found"]])
  const html = await host.render("html")
  assert.match(html, /Answer changed/)
  assert.match(html, /<ins>250,000/)
  assert.match(html, /Lost source/)
  assert.doesNotMatch(html, /five million/, "a quote that was never on its page must not be presented as evidence")
  const md = await host.render("md")
  assert.match(md, /~~1,000,000~~ \*\*250,000\*\*/)
  assert.doesNotMatch(md, /\\\[\d/, "a reader never meets a database key")
})

test("an answer needs a quote the program found, and rewording is not news", { timeout: 60_000 }, async (t) => {
  const invented = "Every plan includes unlimited messages for all customers."
  const docs = "https://acme.example/docs"
  const extra = "Messages are kept for seven days on every plan."
  const host = await campaign([
    { finding: { claim: "Unlimited.", url: docs, quote: invented }, pages: { [docs]: () => body("Nothing of the sort.") } },
    { ...first, answers: [{ ...first.answers![0] as object, answer: "One million messages [2].", because: [2] }] },
    {
      finding: { claim: "Seven days.", url: docs, quote: extra },
      pages: { [pricing]: () => body(quote), [docs]: () => body(extra) },
      answers: [
        { answer: "A million messages each month [2].", because: [3], reason: "Clearer." },
        { answer: "Up to a million messages [2].", because: [], reason: "Clearer still." }
      ]
    },
    { pages: { [pricing]: () => body(quote) } }
  ])
  t.after(() => host.dispose())
  const none = await host.next()
  assert.deepEqual([none.answer.outcome, none.calls.answer, none.report.answer], ["unsupported", 0, null])
  const made = await host.next()
  assert.deepEqual([made.answer.outcome, made.report.answer!.text], ["first", "One million messages [2]."])
  const reworded = await host.next()
  assert.deepEqual([reworded.answer.outcome, reworded.calls.answer], ["reworded", 2])
  assert.equal(reworded.report.answer!.text, "One million messages [2].")
  const quiet = await host.next()
  assert.deepEqual([quiet.answer.outcome, quiet.calls.answer], ["held", 0], "no new evidence must cost no model call")
})

test("a useless reply about the answer is reported, and the evidence waits for the next pass", { timeout: 60_000 }, async (t) => {
  // The first live pass lost its answer to one overlong reply and said the pass was complete.
  const long = { answer: `One million messages [1]. ${"Background. ".repeat(120)}`.trim(), because: [1], reason: "" }
  const host = await campaign([
    { ...first, answers: [long, { nonsense: true }] },
    { pages: { [pricing]: () => body(quote) }, answers: [long, { ...first.answers![0] as object, reason: "Why. ".repeat(300) }] }
  ])
  t.after(() => host.dispose())
  const lost = await host.next()
  assert.deepEqual([lost.answer.outcome, lost.calls.answer, lost.report.answer], ["unweighed", 2, null])
  assert.match(await host.render("html"), /The last pass did not finish[^<]*<\/strong> The model gave no usable answer/)
  assert.match(await host.render("md"), /Last pass: The model gave no usable answer/)
  const kept = await host.next()
  assert.deepEqual(kept.report.answers.map(({ fresh }) => fresh), [1, 0], "a quote is weighed once")
  const steps = await host.render("md")
  assert.match(steps, /No supported answer after 1 pass\. 5 searches, 0 new quotes weighed/)
  assert.doesNotMatch(steps, /Held through/, "there was no answer to hold")
  assert.deepEqual([kept.answer.outcome, kept.calls.answer, kept.report.answer!.text], ["first", 2, "One million messages [1]."])
  assert.doesNotMatch(await host.render("html"), /did not finish/)
})

test("a passage we already had is not a new source, whoever finds it and at whichever address", { timeout: 60_000 }, async (t) => {
  const copy = "https://acme.example/pricing.md"
  const host = await campaign([
    first,
    {
      finding: { claim: "A free account may send a million messages.", url: copy, quote: "The free plan includes **one million** messages" },
      pages: { [pricing]: () => body(quote), [copy]: () => body(quote) },
      answers: [{ answer: "Free accounts send a million messages [2].", because: [2], reason: "Another page." }]
    }
  ])
  t.after(() => host.dispose())
  await host.next()
  const repeated = await host.next()
  assert.equal(repeated.report.totals.found, 2)
  assert.deepEqual([repeated.answer.outcome, repeated.calls.answer], ["held", 0])
  assert.equal(repeated.report.answer!.text, "One million messages [1].")
})

test("a page that cannot be read is never reported as a change", { timeout: 60_000 }, async (t) => {
  const failures: Record<string, () => Response> = {
    "HTTP 503": () => new Response("down", { status: 503 }),
    "HTTP 403": () => new Response("no", { status: 403 }),
    "redirected to an address that is not public": () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }),
    "too many redirects": () => new Response(null, { status: 302, headers: { location: pricing } }),
    "cannot read application/pdf": () => new Response("%PDF", { headers: { "content-type": "application/pdf" } }),
    "the page has almost no text without JavaScript": () =>
      new Response("<html><body><div id=root></div></body></html>", { headers: { "content-type": "text/html" } })
  }
  const host = await campaign([first, ...Object.values(failures).map((page) => ({ pages: { [pricing]: page } }))])
  t.after(() => host.dispose())
  const { report: { answer } } = await host.next()
  for (const note of Object.keys(failures)) {
    const pass = await host.next()
    assert.deepEqual([pass.answer.outcome, pass.calls.answer], ["held", 0], note)
    assert.deepEqual(pass.report.answer, answer, note)
    assert.deepEqual([pass.report.sources[0]!.status, pass.report.sources[0]!.note], ["found", note])
    assert.match(await host.render("html"), /The latest attempt failed/)
  }
})

test("a settled question costs nothing until a source goes, then searches once", { timeout: 60_000 }, async (t) => {
  const gone = { pages: { [pricing]: () => new Response("Gone", { status: 410 }) } }
  const host = await campaign([
    { ...first, decision: "finish" },
    { pages: { [pricing]: () => body(quote) } },
    { ...gone, decision: "finish", answers: [{ answer: "", because: [], reason: "Nothing replaces it yet." }] },
    gone,
    { pages: { [pricing]: () => body(quote) } }
  ])
  t.after(() => host.dispose())
  assert.equal((await host.next()).report.tree!.leads[0]!.status, "finished")
  const watching = await host.next()
  assert.deepEqual(watching.calls, { plan: 0, search: 0, review: 0, answer: 0, pages: 1 })
  const lost = await host.next()
  assert.deepEqual([lost.calls.search, lost.calls.answer, lost.report.answer!.lost], [5, 1, [1]])
  assert.match(await host.render("html"), /Check this answer/)
  assert.match(await host.render("md"), /Check this answer/)
  const still = await host.next()
  assert.deepEqual([still.calls.search, still.calls.answer], [0, 0], "one lost source must not buy a search on every tick")
  const back = await host.next()
  assert.deepEqual(back.report.answer!.lost, [])
})

test("the campaign survives the process, and web text cannot escape the page", { timeout: 60_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "research-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const hostile = "The plan <img src=x onerror=alert(1)> includes \"one\" | million `messages`"
  const turn: Turn = {
    ...first,
    finding: { claim: hostile, url: `${pricing}?q="><script>alert(1)</script>`, quote },
    pages: { [new URL(`${pricing}?q="><script>alert(1)</script>`).href]: () => body(quote) },
    answers: [{ answer: `<b>One</b> million ](javascript:alert(one)) [1].`, because: [1], reason: "<script>alert(2)</script>" }]
  }
  const one = await campaign([turn, turn], { directory })
  const before = (await one.next()).report
  const html = await one.render("html")
  const md = await one.render("md")
  await one.dispose()
  assert.doesNotMatch(html, /<(?:script|img|b)[\s>]/)
  assert.doesNotMatch(html, /href="(?!https:|#)/)
  assert.doesNotMatch(md, /<(?:script|img|b)[\s>]/)
  assert.doesNotMatch(md, /(?<!\\)\]\(javascript/, "a claim must not make a Markdown link")
  const two = await campaign([turn, turn], { directory, first: 1 })
  t.after(() => two.dispose())
  assert.deepEqual((await two.read()).answer, before.answer)
  assert.equal((await two.next()).answer.outcome, "held")
})

test("JSON stays the default, and the page is sent with a policy that runs nothing", { timeout: 60_000 }, async (t) => {
  const host = await campaign([])
  t.after(() => host.dispose())
  const get = (accept?: string) => host.mf.dispatchFetch("https://research/", accept ? { headers: { accept } } : {})
  assert.match((await get()).headers.get("content-type")!, /^application\/json/)
  assert.match((await get("*/*")).headers.get("content-type")!, /^application\/json/)
  assert.match((await get("text/markdown")).headers.get("content-type")!, /^text\/markdown/)
  const page = await get("text/html,application/xhtml+xml")
  assert.match(page.headers.get("content-type")!, /^text\/html/)
  assert.match(page.headers.get("content-security-policy")!, /default-src 'none'/)
  assert.match(await page.text(), /No question yet/)
})

test("a pass that was cut short is finished by the next one", { timeout: 90_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "research-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const one = await campaign([{ ...first, hang: true }], { directory, stallMs: 1500 })
  await assert.rejects(one.next(), /stopped making progress/)
  assert.equal((await one.read()).active, true)
  await one.dispose()
  const two = await campaign([first], { directory, first: 1 })
  t.after(() => two.dispose())
  const { answer, report } = await two.pass(9000)
  assert.deepEqual([answer?.run, answer?.outcome, report.active], ["research-1000", "first", false])
})

test("a lead with nothing new to ask closes instead of blocking the campaign", { timeout: 60_000 }, async (t) => {
  const same = { brief: "The same question" }
  const host = await campaign([same, same, { ...same, decision: "finish" }, same])
  t.after(() => host.dispose())
  await host.next()
  const repeated = await host.next()
  assert.deepEqual([repeated.calls.plan, repeated.calls.search, repeated.report.tree!.round], [2, 0, 2])
  assert.match(repeated.answer.reason, /no new search to propose/)
  assert.equal(repeated.report.tree!.leads[0]!.status, "pruned", "two passes that added nothing close the lead")
  assert.deepEqual((await host.next()).calls, { plan: 0, search: 0, review: 0, answer: 0, pages: 0 })
})

test("a settled question can be asked again when it is due", { timeout: 60_000 }, async (t) => {
  const again = { ...first, brief: "The same question", decision: "finish" as const }
  const host = await campaign([again, { ...again, answers: [] }], { revisitDays: 0 })
  t.after(() => host.dispose())
  await host.next()
  const due = await host.next()
  assert.deepEqual([due.calls.plan, due.calls.search, due.answer.outcome], [1, 5, "held"])
})

test("a campaign closed before answers were kept is searched for one", { timeout: 60_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "research-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const old = await campaign([{ decision: "finish" }], { directory })
  await old.next()
  await old.dispose()
  const files = (await readdir(directory, { recursive: true })).filter((name) => name.endsWith(".sqlite"))
  let cleared = 0
  for (const name of files) {
    const db = new DatabaseSync(join(directory, name))
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='research_answers'").get()) {
      db.exec("DROP TABLE research_answers; DROP TABLE research_quotes")
      cleared++
    }
    db.close()
  }
  assert.equal(cleared, 1)
  const upgraded = await campaign([first, first], { directory, first: 1 })
  t.after(() => upgraded.dispose())
  const { answer, calls } = await upgraded.next()
  assert.deepEqual([calls.search, answer.outcome], [5, "first"])
})

test("an answer can cite only a passage the model was shown", { timeout: 60_000 }, async (t) => {
  const copy = "https://acme.example/pricing.md"
  const news = "https://acme.example/news"
  const extra = "Messages are kept for seven days on every plan."
  const pages = { [pricing]: () => body(quote), [copy]: () => body(quote), [news]: () => body(extra) }
  let shown: number[] = []
  const host = await campaign([
    first,
    { finding: { claim: "The same passage, elsewhere.", url: copy, quote }, pages },
    {
      finding: { claim: "Seven days.", url: news, quote: extra },
      pages,
      answers: [
        (input: { evidence: { id: number }[] }) => {
          shown = input.evidence.map(({ id }) => id)
          return { answer: "A million messages [2], kept for seven days [3].", because: [3], reason: "News." }
        },
        { answer: "A million messages [1], kept for seven days [3].", because: [3], reason: "News." }
      ]
    }
  ])
  t.after(() => host.dispose())
  await host.next()
  await host.next()
  const last = await host.next()
  assert.deepEqual(shown, [1, 3])
  assert.deepEqual([last.answer.outcome, last.calls.answer], ["changed", 2])
})

test("a page that loses the passage and then disappears is one loss", { timeout: 60_000 }, async (t) => {
  const missing = { pages: { [pricing]: () => body("The plan has changed.") } }
  const gone = { pages: { [pricing]: () => new Response("Gone", { status: 410 }) } }
  const stands = { decision: "finish" as const, answers: [{ answer: "", because: [], reason: "Nothing replaces it." }] }
  const host = await campaign([{ ...first, decision: "finish" }, { ...missing, ...stands }, { ...gone, ...stands }])
  t.after(() => host.dispose())
  await host.next()
  assert.deepEqual((await host.next()).calls.search, 5)
  const later = await host.next()
  assert.deepEqual([later.calls.search, later.calls.answer, later.report.sources[0]!.status], [0, 0, "gone"])
})

test("a loss that was searched but not weighed asks the model again, not the web", { timeout: 60_000 }, async (t) => {
  const gone = { decision: "finish" as const, pages: { [pricing]: () => new Response("Gone", { status: 410 }) } }
  const host = await campaign([
    { ...first, decision: "finish" },
    { ...gone, answers: [{}, {}] },
    { ...gone, answers: [{ answer: "", because: [], reason: "Nothing replaces it." }] }
  ])
  t.after(() => host.dispose())
  await host.next()
  const failed = await host.next()
  assert.deepEqual([failed.calls.search, failed.answer.outcome], [5, "unweighed"])
  const next = await host.next()
  assert.deepEqual([next.calls.search, next.calls.answer, next.answer.outcome], [0, 1, "held"])
})

test("evidence that never gets a usable reply stops costing calls", { timeout: 60_000 }, async (t) => {
  const page = { pages: { [pricing]: () => body(quote) } }
  const host = await campaign([{ ...first, decision: "finish", answers: [{}, {}] }, page, page, page])
  t.after(() => host.dispose())
  const calls: number[] = []
  for (let pass = 0; pass < 4; pass++) {
    const { answer, calls: { answer: asked } } = await host.next()
    assert.equal(answer.outcome, "unweighed", answer.reason)
    calls.push(asked)
  }
  assert.deepEqual(calls, [2, 2, 2, 0])
})

test("a revisit whose plan failed asks the same way again", { timeout: 60_000 }, async (t) => {
  const again = { ...first, brief: "The same question", decision: "finish" as const }
  const host = await campaign([again, { ...again, brief: "" }, again], { revisitDays: 0 })
  t.after(() => host.dispose())
  await host.next()
  await assert.rejects(host.next(), /did not finish/)
  const { calls } = await host.next()
  assert.deepEqual([calls.plan, calls.search], [1, 5])
})

test("a number nobody quoted is refused, and the evidence is weighed again", { timeout: 60_000 }, async (t) => {
  const dated = { answer: "One million messages until 2029 [1].", because: [1], reason: "The page says so." }
  const host = await campaign([
    { ...first, answers: [dated, dated] },
    { pages: { [pricing]: () => body(quote) }, answers: [dated, first.answers![0]] }
  ])
  t.after(() => host.dispose())
  const refused = await host.next()
  assert.deepEqual([refused.answer.outcome, refused.calls.answer, refused.report.answer], ["unsupported", 2, null])
  assert.equal(refused.answer.reason, "A draft answer was discarded. No passage it cited states 2029.")
  const kept = await host.next()
  assert.deepEqual([kept.answer.outcome, kept.report.answer!.text], ["first", "One million messages [1]."])
})

test("a quote that could not be checked is judged when it is reported again", { timeout: 60_000 }, async (t) => {
  const host = await campaign([
    { ...first, pages: { [pricing]: () => new Response("down", { status: 503 }) } },
    { ...first, pages: { [pricing]: () => body("The plan has changed.") } }
  ])
  t.after(() => host.dispose())
  assert.equal((await host.next()).report.totals.unread, 1)
  const { totals } = (await host.next()).report
  assert.deepEqual([totals.findings, totals.missing, totals.unread], [1, 1, 0])
})

test("a reply that runs long or carries stray spaces does not cost the pass", { timeout: 60_000 }, async (t) => {
  const host = await campaign([
    { finding: { claim: "No quote.", url: pricing, quote: null }, brief: "A long brief. ".repeat(50).trim(), summary: ` ${"A long review. ".repeat(150)}` },
    { ...first, finding: { claim: " One million messages. ", url: pricing, quote: ` ${quote}\n` }, answers: [{ ...first.answers![0] as object, answer: "One million messages [2].", because: [2] }] }
  ])
  t.after(() => host.dispose())
  assert.deepEqual((await host.next()).report.totals, { findings: 1, found: 0, missing: 0, unread: 0, unquoted: 1 })
  assert.equal((await host.next()).answer.outcome, "first")
})
