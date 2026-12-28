import { type Request as Outbound, Response } from "miniflare"
import { reply, type Wire } from "./host.ts"

/**
 * An invented product and four invented pages. The Worker is the real one. Only the network is scripted, so the demo
 * needs no key and shows the same screens every time.
 */
export const question = "How many messages a month does the Acme Queue free plan include?"

const filler = "Acme Queue is an invented message queue used to demonstrate Smithers Research. ".repeat(8)
const html = (body: string) =>
  new Response(`<!doctype html><html><head><title>Acme Queue</title></head><body><p>${filler}</p>${body}</body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" }
  })

const pages: Readonly<Record<string, (pass: number) => Response>> = {
  "https://acmequeue.example/pricing": (pass) =>
    html(
      pass < 3
        ? "<h2>Free</h2><p>The free plan includes <strong>1,000,000 messages</strong> per month.</p>"
        : "<h2>Free</h2><p>The free plan includes <strong>250,000 messages</strong> per month.</p>"
    ),
  "https://acmequeue.example/docs/limits": () =>
    html("<p>Messages over the monthly allowance are rejected with status 429 until the next billing month.</p>"),
  "https://acmequeue.example/changelog": () =>
    html("<h3>Free plan</h3><p>From this month the free plan includes 250,000 messages per month, down from 1,000,000.</p>"),
  "https://queue-news.example/acme": () => html("<p>A review of Acme Queue that never mentions what the free plan costs.</p>")
}

interface Item {
  readonly claim: string
  readonly url: string
  readonly quote: string
}
const found: readonly (readonly Item[])[] = [
  [
    {
      claim: "The free plan includes 1,000,000 messages a month.",
      url: "https://acmequeue.example/pricing",
      quote: "The free plan includes 1,000,000 messages per month."
    },
    {
      claim: "The free plan includes 5,000,000 messages a month.",
      url: "https://queue-news.example/acme",
      quote: "Acme gives away five million messages every single month."
    }
  ],
  [{
    claim: "Messages over the allowance are rejected until the next month.",
    url: "https://acmequeue.example/docs/limits",
    quote: "Messages over the monthly allowance are rejected with status 429"
  }],
  [{
    claim: "The free plan allowance fell to 250,000 messages a month.",
    url: "https://acmequeue.example/changelog",
    quote: "From this month the free plan includes 250,000 messages per month, down from 1,000,000."
  }]
]

/** Finding IDs follow the order in which the passes report: the pricing page is 1, the changelog is 4. */
const answers = [
  {
    answer: "The free plan includes 1,000,000 messages a month [1].",
    because: [1],
    reason: "The vendor's pricing page states the allowance."
  },
  { answer: "", because: [], reason: "The limits page explains what happens past the allowance. It does not change the number." },
  {
    answer: "The free plan includes 250,000 messages a month, down from 1,000,000 [4].",
    because: [4, 1],
    reason: "The changelog announces a lower allowance, and the pricing page no longer states the old one."
  }
]

export const scripted = (pass: () => number) => async (request: Outbound): Promise<Response> => {
  const url = new URL(request.url)
  if (url.hostname !== "api.openai.com") {
    return pages[url.href]?.(pass()) ?? new Response("Not found", { status: 404 })
  }
  const body = await request.json() as Wire
  const { index } = JSON.parse(body.input[0]!.content[0]!.text) as { index: number }
  const turn = pass()
  if (body.instructions.includes("research planner. Design")) {
    return reply(JSON.stringify({ briefs: [`Find what Acme Queue documents about its free plan, look ${turn}`] }))
  }
  if (body.tools) {
    const items = index === 0 ? found[turn - 1] ?? [] : []
    return reply(JSON.stringify({
      findings: items.map((item) => ({ ...item, evidence: "Stated on the page.", relevance: 5, strength: 5 }))
    }))
  }
  if (body.instructions.includes("current answer to one standing question")) return reply(JSON.stringify(answers[turn - 1]))
  return reply(JSON.stringify({
    summary: `Reviewed pass ${turn}.`,
    decision: turn < 3 ? "direct" : "finish",
    reason: turn < 3 ? "Plan limits change, so keep looking." : "The vendor's own pages settle the question.",
    priority: 3,
    children: []
  }))
}
