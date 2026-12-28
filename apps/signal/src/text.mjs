/** Text extraction, hashing and word diffs. Pure: no clock, no network, no files. */
import { createHash } from "node:crypto"

export const sha256 = (value) => createHash("sha256").update(value).digest("hex")

/** The names of characters 160 to 255, in order. */
const LATIN = ("nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute " +
  "micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring " +
  "AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml " +
  "times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil " +
  "egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash " +
  "ugrave uacute ucirc uuml yacute thorn yuml").split(" ")
const NAMED = {
  ...Object.fromEntries(LATIN.map((name, index) => [name, String.fromCharCode(160 + index)])),
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", trade: "™", euro: "€", rarr: "→", larr: "←", le: "≤", ge: "≥", ne: "≠"
}

/** Decodes one level of character references. Unknown references stay as written. */
export const decodeEntities = (value) =>
  value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,31});/gi, (whole, body) => {
    if (body[0] !== "#") return Object.hasOwn(NAMED, body) ? NAMED[body] : whole
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd"
    return String.fromCodePoint(code)
  })

const BLOCK = /^(address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)$/
const SKIP = /^(script|style|noscript|template|svg|head|iframe)$/
/** Struck text is what a publisher took back, so it is not part of what the item says now. */
const STRUCK = /^(del|s|strike)$/

/** Visible text of an HTML fragment, one block per line. Scripts, styles and struck text are dropped. */
export const htmlToText = (html) => {
  // As in a browser, a line break in the source of a paragraph is a space. Text without tags keeps its lines.
  const tagged = /<[a-z/!]/i.test(html)
  let preserve = !tagged
  const words = (from, to) => preserve ? html.slice(from, to) : html.slice(from, to).replace(/[\r\n]+/g, " ")
  let out = ""
  let at = 0
  while (at < html.length) {
    const open = html.indexOf("<", at)
    if (open === -1) {
      out += words(at)
      break
    }
    out += words(at, open)
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4)
      at = end === -1 ? html.length : end + 3
      continue
    }
    const tag = /^<\/?([a-z][a-z0-9:-]*)/i.exec(html.slice(open, open + 64))
    if (tag === null && !/^<[!?]/.test(html.slice(open, open + 2))) {
      out += "<"
      at = open + 1
      continue
    }
    const end = tagEnd(html, open)
    const name = tag === null ? "" : tag[1].toLowerCase()
    at = end
    if (name === "pre") preserve = html[open + 1] !== "/"
    if (html[open + 1] !== "/" && (SKIP.test(name) || STRUCK.test(name)) && html[end - 2] !== "/") {
      const closing = new RegExp(`</${name}(?=[\\s>/])`, "gi")
      closing.lastIndex = end
      const close = closing.exec(html)?.index ?? -1
      if (close !== -1) at = tagEnd(html, close)
      else if (SKIP.test(name)) at = html.length
    }
    if (BLOCK.test(name)) out += "\n"
  }
  return tidy(decodeEntities(out))
}

/** The end of a tag. As in a browser, a quote opens a value only right after `=`; elsewhere it is an ordinary character. */
const tagEnd = (html, from) => {
  let quote = ""
  let value = false
  for (let i = from + 1; i < html.length; i++) {
    const c = html[i]
    if (quote !== "") {
      if (c === quote) quote = ""
    } else if (c === ">") return i + 1
    else if (value && (c === "\"" || c === "'")) {
      quote = c
      value = false
    } else if (c === "=") value = true
    else if (!/\s/.test(c)) value = false
  }
  return html.length
}

/** The first element of a name as `[start, contentStart, contentEnd]`, found in one pass. */
export const element = (html, name) => {
  const start = new RegExp(`<${name}(?=[\\s>/])`, "i").exec(html)?.index
  if (start === undefined) return null
  const inner = tagEnd(html, start)
  const closing = new RegExp(`</${name}(?=[\\s>/])`, "gi")
  closing.lastIndex = inner
  return [start, inner, closing.exec(html)?.index ?? html.length]
}

export const tidy = (text) =>
  text.normalize("NFC").replace(/[\u200b\u200c\u200d\u2060\ufeff]/g, "").split(/\r\n?|\n/)
    .map((line) => line.replace(/\s+/g, " ").trim()).filter((line) => line !== "").join("\n")

const LINKING = /(?:^|[\s,])(?:a|an|the|is|are|was|be|not|no|only|and|or|but|if|unless|except|when|with|without|for|to|of|in|on|at|by|from|than|as)$/i

/** Whether a line break falls inside a sentence, as it does in text wrapped at a fixed width. */
export const wrapped = (line, next) =>
  !/[.!?:;]["”’)]?$/.test(line) && (/^\p{Ll}/u.test(next) && !/^[a-z]+(?:\([^)]*\))?!?:/.test(next) || /,$/.test(line) || LINKING.test(line))

/** Whether a sentence ends between `before` and `next`. In doubt it does not: "vs. 10", "e.g. Windows", "safe... unless". */
export const sentenceEnds = (before, next) =>
  /[.!?]["”’)]?$/.test(before) && !/\.\.["”’)]?$/.test(before) && !/^[\p{Ll}\d]/u.test(next) &&
  !/(?:^|[\s(])(?:vs|e\.g|i\.e|cf|approx|inc|ltd|corp|mr|mrs|ms|dr|st|no|fig|etc|\p{L})\.$/iu.test(before)

/** Longest-common-subsequence diff over lines, then words within one replaced run. */
export const diffText = (before, after) => {
  const lines = diff(before.split("\n"), after.split("\n"))
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i]
    const b = lines[i + 1]
    if (a.op === "del" && b?.op === "add") {
      out.push(...diff(words(a.items.join("\n")), words(b.items.join("\n"))).map(({ op, items }) => ({
        op, text: items.join("")
      })))
      out.push({ op: "same", text: "\n" })
      i++
    } else out.push({ op: a.op, text: a.items.join("\n") + "\n" })
  }
  return merge(out)
}

const words = (text) => text.match(/\s+|[^\s]+/g) ?? []

const merge = (parts) => {
  const out = []
  for (const part of parts) {
    if (part.text === "") continue
    const last = out.at(-1)
    if (last?.op === part.op) last.text += part.text
    else out.push({ ...part })
  }
  return out
}

const LIMIT = 4_000_000

const diff = (a, b) => {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail)
  const y = b.slice(head, b.length - tail)
  const out = []
  const push = (op, item) => {
    const last = out.at(-1)
    if (last?.op === op) last.items.push(item)
    else out.push({ op, items: [item] })
  }
  for (const item of a.slice(0, head)) push("same", item)
  // A comparison too large for the table reports the whole run as replaced, which is true and bounded.
  if (x.length * y.length > LIMIT) {
    for (const item of x) push("del", item)
    for (const item of y) push("add", item)
  } else {
    const width = y.length + 1
    const table = new Uint32Array((x.length + 1) * width)
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        table[i * width + j] = x[i] === y[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        push("same", x[i++])
        j++
      } else if (i < x.length && (j === y.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) push("del", x[i++])
      else push("add", y[j++])
    }
  }
  for (const item of a.slice(a.length - tail)) push("same", item)
  return out
}
