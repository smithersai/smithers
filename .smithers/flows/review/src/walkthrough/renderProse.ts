import type { Cite } from "./citations.ts"
import { escapeHtml } from "./escapeHtml.ts"

function renderInline(escaped: string, cite?: Cite): string {
  // Code spans are set aside while emphasis is read, so `a * b * c` keeps its
  // asterisks and a cited path never gains markup inside its link. NUL marks
  // each place; it cannot come from the text, which loses its own first.
  const spans: Array<string> = []
  return escaped
    .replaceAll("\0", "")
    .replace(/`([^`]+)`/g, (_, code: string) => {
      spans.push(cite?.(code) ?? `<code>${code}</code>`)
      return `\0${spans.length - 1}\0`
    })
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    // eslint-disable-next-line no-control-regex
    .replace(/\0(\d+)\0/g, (_, index: string) => spans[Number(index)]!)
}

/**
 * Escape-first inline-only markdown (backtick code, **bold**, *emphasis*)
 * for single-line contexts like diff-card intros. Same escaping guarantee as
 * renderProse: input is HTML-escaped before any transformation.
 */
export function renderProseInline(text: string, cite?: Cite): string {
  return renderInline(escapeHtml(text), cite)
}

/**
 * Escape-first markdown subset for narrator prose: paragraphs, ### headings,
 * - lists, 1. ordered lists, > blockquotes, ``` fences, and inline code,
 * bold, and emphasis. Input is HTML-escaped before any transformation, so
 * narrator output cannot inject markup into the page. `cite` turns a code span
 * naming a line into a link (`citationsFor`).
 */
export function renderProse(text: string, cite?: Cite): string {
  const out: Array<string> = []
  const lines = escapeHtml(text).split("\n")
  let paragraph: Array<string> = []
  let list: Array<string> = []
  let ordered: Array<string> = []
  let quote: Array<string> = []
  let fence: Array<string> | null = null

  const flushParagraph = () => {
    if (paragraph.length > 0) out.push(`<p>${renderInline(paragraph.join(" "), cite)}</p>`)
    paragraph = []
  }
  const flushList = () => {
    if (list.length > 0) out.push(`<ul>${list.map((item) => `<li>${renderInline(item, cite)}</li>`).join("")}</ul>`)
    list = []
  }
  const flushOrdered = () => {
    if (ordered.length > 0) {
      out.push(`<ol>${ordered.map((item) => `<li>${renderInline(item, cite)}</li>`).join("")}</ol>`)
    }
    ordered = []
  }
  const flushQuote = () => {
    if (quote.length > 0) out.push(`<blockquote>${renderInline(quote.join(" "), cite)}</blockquote>`)
    quote = []
  }
  const flushAll = () => {
    flushParagraph()
    flushList()
    flushOrdered()
    flushQuote()
  }

  for (const line of lines) {
    if (fence !== null) {
      if (/^```/.test(line.trim())) {
        out.push(`<pre class="prose-code"><code>${fence.join("\n")}</code></pre>`)
        fence = null
      } else {
        fence.push(line)
      }
      continue
    }
    const trimmed = line.trim()
    if (/^```/.test(trimmed)) {
      flushAll()
      fence = []
      continue
    }
    if (trimmed === "") {
      flushAll()
      continue
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed)
    if (heading) {
      flushAll()
      const level = Math.min(heading[1]!.length + 2, 6)
      out.push(`<h${level}>${renderInline(heading[2]!, cite)}</h${level}>`)
      continue
    }
    if (/^[-*]\s+/.test(trimmed)) {
      flushParagraph()
      flushOrdered()
      flushQuote()
      list.push(trimmed.replace(/^[-*]\s+/, ""))
      continue
    }
    if (/^\d{1,3}[.)]\s+/.test(trimmed)) {
      flushParagraph()
      flushList()
      flushQuote()
      ordered.push(trimmed.replace(/^\d{1,3}[.)]\s+/, ""))
      continue
    }
    if (/^&gt;\s?/.test(trimmed)) {
      flushParagraph()
      flushList()
      flushOrdered()
      quote.push(trimmed.replace(/^&gt;\s?/, ""))
      continue
    }
    flushList()
    flushOrdered()
    flushQuote()
    paragraph.push(trimmed)
  }
  if (fence !== null) out.push(`<pre class="prose-code"><code>${fence.join("\n")}</code></pre>`)
  flushAll()
  return out.join("\n")
}
