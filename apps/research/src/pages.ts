import { Context, Effect, Layer, Schema, Stream } from "effect"
import { HttpClient } from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import { contains, pageText, quotable } from "./quote.ts"

/**
 * - `found`: the passage is on the cited page.
 * - `missing`: the page was read and does not contain the passage.
 * - `gone`: the server says the page does not exist.
 * - `unread`: the page could not be judged. This is never evidence of a change.
 */
export const QuoteStatus = Schema.Literals(["found", "missing", "gone", "unread"])
export type QuoteStatus = typeof QuoteStatus.Type
export interface QuoteCheck {
  readonly status: QuoteStatus
  readonly note: string
}

export type Page =
  | { readonly kind: "text"; readonly text: string; readonly cut: boolean }
  | { readonly kind: "gone" | "unread"; readonly note: string }

export class Pages extends Context.Service<Pages, {
  readonly read: (url: string) => Effect.Effect<Page>
}>()("research/Pages") {}

const maxBytes = 3 * 1024 * 1024
const maxHops = 5
const timeoutMs = 20_000
/** A page with less text than this is usually an application shell, a consent screen or a bot check. */
const minText = 400

const reserved = /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid|onion)$/u

/** Only ordinary public HTTPS origins. The model chose the address, so it is untrusted. */
export const publicUrl = (value: string, base?: string) => {
  if (!URL.canParse(value, base)) return undefined
  const url = new URL(value, base)
  const host = url.hostname.toLowerCase().replace(/\.$/u, "")
  if (url.protocol !== "https:" || url.username || url.password || url.port) return undefined
  // The URL parser has already turned every numeric IPv4 spelling into dotted decimal.
  if (host.startsWith("[") || /^[\d.]+$/u.test(host) || !host.includes(".") || reserved.test(host)) return undefined
  url.hash = ""
  return url
}

const unread = (note: string): Page => ({ kind: "unread", note })

/** Reads at most {@link maxBytes}. The rest of the body is never requested from the stream. */
const readBody = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) =>
  Effect.gen(function*() {
    let size = 0
    const chunks: Uint8Array[] = []
    yield* stream.pipe(
      Stream.takeWhile(() => size <= maxBytes),
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          chunks.push(chunk)
          size += chunk.byteLength
        })
      )
    )
    const body = new Uint8Array(Math.min(size, maxBytes))
    let offset = 0
    for (const chunk of chunks) {
      const part = chunk.subarray(0, body.length - offset)
      body.set(part, offset)
      offset += part.byteLength
      if (offset === body.length) break
    }
    return { body, cut: size > maxBytes }
  })

/** Follows redirects itself so that every hop passes {@link publicUrl}. The client must return redirects unfollowed. */
export const live = Layer.effect(
  Pages,
  Effect.gen(function*() {
    const client = yield* HttpClient
    const read = Effect.fn("research.page")(function*(address: string) {
      let url = publicUrl(address)
      for (let hop = 0; hop <= maxHops; hop++) {
        if (!url) return unread(hop ? "redirected to an address that is not public" : "not a public address")
        const response = yield* client.execute(
          HttpClientRequest.setHeaders(HttpClientRequest.get(url.href), {
            accept: "text/html, text/plain;q=0.9, */*;q=0.1",
            "user-agent": "SmithersResearch/1 (+https://smithers.sh)"
          })
        )
        const { status, headers } = response
        const location = headers["location"]
        if (status >= 300 && status < 400 && location) {
          url = publicUrl(location, url.href)
          continue
        }
        if (status === 404 || status === 410) return { kind: "gone", note: `HTTP ${status}` } satisfies Page
        if (status < 200 || status >= 300) return unread(`HTTP ${status}`)
        const type = (headers["content-type"] ?? "").toLowerCase()
        if (!/^(?:text\/|application\/(?:xhtml\+xml|json|xml))/u.test(type)) {
          return unread(`cannot read ${type.split(";")[0] || "this content type"}`)
        }
        const { body, cut } = yield* readBody(response.stream)
        const declared = /<meta[^>]{0,200}charset\s{0,4}=\s{0,4}["']?([\w-]{1,40})/iu
        const charset = /charset="?([\w-]+)/u.exec(type)?.[1] ??
          (/html/u.test(type) ? declared.exec(new TextDecoder("latin1").decode(body.subarray(0, 2048)))?.[1] : undefined) ??
          "utf-8"
        const raw = yield* Effect.try({ try: () => new TextDecoder(charset), catch: () => "charset" }).pipe(
          Effect.orElseSucceed(() => new TextDecoder()),
          Effect.map((decoder) => decoder.decode(body))
        )
        return { kind: "text", text: /html/u.test(type) ? pageText(raw) : raw, cut } satisfies Page
      }
      return unread("too many redirects")
    })
    return Pages.of({
      read: (url) =>
        read(url).pipe(
          Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.succeed(unread("timed out")) }),
          Effect.catch(() => Effect.succeed(unread("could not connect"))),
          Effect.scoped
        )
    })
  })
)

/** A page that cannot be judged stays `unread`. It must never look like a page that changed. */
export const judge = (page: Page, quote: string): QuoteCheck => {
  if (page.kind !== "text") return { status: page.kind, note: page.note }
  if (!quotable(quote)) return { status: "unread", note: "the quote is too short to check" }
  if (contains(page.text, quote)) return { status: "found", note: "" }
  if (page.text.replace(/\s+/gu, " ").trim().length < minText) {
    return { status: "unread", note: "the page has almost no text without JavaScript" }
  }
  if (page.text.includes("\ufffd") && /[^\x00-\x7f]/u.test(quote)) {
    return { status: "unread", note: "the page's text could not be decoded" }
  }
  if (page.cut) return { status: "unread", note: "the page is too long to read in full" }
  return { status: "missing", note: "the page does not contain these words" }
}

export const checkQuote = (url: string, quote: string) =>
  Effect.gen(function*() {
    return judge(yield* (yield* Pages).read(url), quote)
  })
