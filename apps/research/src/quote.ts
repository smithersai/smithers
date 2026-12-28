/**
 * Decides whether a quoted passage is on a page.
 *
 * Matching is exact after folding differences that carry no meaning: letter case, white space, quotation mark and dash
 * styles, ligatures, invisible characters, footnote markers and Markdown markup. It is never approximate. An approximate match
 * would hide the edits this product exists to report, such as 38% becoming 40%.
 */

/** Scripts written without spaces between words. */
const unspaced = "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}]"
const invisible = /[\u00ad\u200b-\u200f\u2060\ufeff]/gu
const folds: readonly (readonly [RegExp, string])[] = [
  [invisible, ""],
  // Researchers often read a Markdown rendering of a page that is served as HTML. The markup is not the page's words.
  [/\\([\\`*_{}[\]()#+.!|>~-])/gu, "$1"],
  [/!?\[([^[\]\n]{1,200})\]\((?:[^()\s]|\([^()\s]{0,200}\)){0,500}(?:\s"[^"\n]{0,200}")?\)/gu, "$1"],
  [/\[([^[\]\n]{1,200})\]\[\]/gu, "$1"],
  [/[`*]/gu, ""],
  // An underscore inside a name such as changed_output stays.
  [/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, ""],
  [/\|/gu, " "],
  [/[\u2018\u2019\u201a\u201b\u2032\u02bc]/gu, "'"],
  [/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/gu, "\""],
  [/[\u2010-\u2015\u2212]/gu, "-"],
  [/\u2026/gu, "..."],
  [/\ufb00/gu, "ff"],
  [/\ufb01/gu, "fi"],
  [/\ufb02/gu, "fl"],
  [/\ufb03/gu, "ffi"],
  [/\ufb04/gu, "ffl"],
  [/\[(?:\d{1,3}|[a-z]|note \d{1,2}|citation needed)\]/giu, ""],
  [/\s+/gu, " "],
  [/ (?=[.,;:!?)\]])/gu, ""],
  // Data files are printed with and without space inside their braces.
  [/ ?([{}[\]]) ?/gu, "$1"],
  // A line break inside unspaced text is layout.
  [new RegExp(`(?<=${unspaced}) (?=${unspaced})`, "gu"), ""]
]

export const fold = (text: string) =>
  folds.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text.normalize("NFC"))
    .toLowerCase().trim()

/** Shorter fragments appear on pages by chance and prove nothing. */
const meaningful = (part: string) =>
  (part.length >= 20 && part.split(" ").length >= 4) || (part.match(new RegExp(unspaced, "gu"))?.length ?? 0) >= 12

/** The passages of a quote, split where it was shortened with an ellipsis. Its own outer punctuation is not evidence. */
const passages = (quote: string) =>
  fold(quote).split(/\[\.\.\.\]|\.\.\./u).map((part) => part.replace(/^[\s"',;:.]+|[\s"',;:.]+$/gu, ""))
    .filter((part) => part !== "")

export const quotable = (quote: string) => {
  const parts = passages(quote)
  return parts.length > 0 && parts.every(meaningful)
}

const letter = /[\p{L}\p{N}]/u
const spaceless = new RegExp(unspaced, "u")

/** Whether a match at `at` stands alone, and is not the tail of 15 or the head of 1,000,000,000. */
const whole = (text: string, part: string, at: number) => {
  const end = at + part.length
  const joins = (inner: string, outer: string) =>
    letter.test(inner) && letter.test(outer) && !spaceless.test(inner) && !spaceless.test(outer)
  const digit = (value: string | undefined) => value !== undefined && value >= "0" && value <= "9"
  const separated = (value: string | undefined) => value === "," || value === "."
  return !joins(part[0]!, text[at - 1] ?? " ") && !joins(part.at(-1)!, text[end] ?? " ") &&
    !(digit(part[0]) && separated(text[at - 1]) && digit(text[at - 2])) &&
    !(digit(part.at(-1)) && separated(text[end]) && digit(text[end + 1]))
}

/** Every passage must be present, in order. */
export const contains = (page: string, quote: string) => {
  if (!quotable(quote)) return false
  const text = fold(page)
  let from = 0
  for (const part of passages(quote)) {
    let at = text.indexOf(part, from)
    while (at !== -1 && !whole(text, part, at)) at = text.indexOf(part, at + 1)
    if (at === -1) return false
    from = at + part.length
  }
  return true
}

const inline = new Set(
  ("a abbr acronym b bdi bdo big cite code data del dfn em font i ins kbd label mark q s samp small span strong sub sup " +
    "time tt u var wbr").split(" ")
)
/** Elements whose content a reader never sees as page text. */
const silent = new Set(["script", "style", "template", "svg", "noscript", "iframe", "textarea"])
/** The HTML names of U+00A0 to U+00FF, in order. Matching ignores letter case, so one name serves both. */
const latin = ("nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute " +
  "micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil " +
  "Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute " +
  "Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute " +
  "icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml").split(" ")
const entities = new Map([
  ...latin.map((name, index) => [name.toLowerCase(), String.fromCodePoint(0xa0 + index)] as const),
  ...Object.entries({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: "\"",
    apos: "'",
    times: "\u00d7",
    ensp: " ",
    emsp: " ",
    thinsp: " ",
    zwj: "",
    zwnj: "",
    mdash: "\u2014",
    ndash: "\u2013",
    minus: "\u2212",
    lsquo: "\u2018",
    rsquo: "\u2019",
    sbquo: "\u201a",
    ldquo: "\u201c",
    rdquo: "\u201d",
    bdquo: "\u201e",
    prime: "\u2032",
    hellip: "\u2026",
    bull: "\u2022",
    trade: "\u2122",
    euro: "\u20ac",
    larr: "\u2190",
    uarr: "\u2191",
    rarr: "\u2192",
    darr: "\u2193",
    ne: "\u2260",
    le: "\u2264",
    ge: "\u2265",
    asymp: "\u2248",
    infin: "\u221e",
    radic: "\u221a",
    sum: "\u2211",
    check: "\u2713",
    dagger: "\u2020",
    alpha: "\u03b1",
    beta: "\u03b2",
    gamma: "\u03b3",
    delta: "\u03b4",
    lambda: "\u03bb",
    mu: "\u03bc",
    pi: "\u03c0",
    sigma: "\u03c3",
    omega: "\u03c9",
    lbrack: "[",
    rbrack: "]",
    lowbar: "_",
    num: "#",
    colon: ":",
    comma: ",",
    period: ".",
    sol: "/"
  })
])

const decode = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/giu, (whole, decimal, hex, name) => {
    if (name) return entities.get(name.toLowerCase()) ?? whole
    const point = decimal ? Number(decimal) : Number.parseInt(hex, 16)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : ""
  })

/**
 * The visible text of an HTML document. One forward pass: every search starts after the text already consumed, so hostile
 * markup cannot make it quadratic.
 */
export const pageText = (html: string) => {
  const out: string[] = []
  // The next position of each delimiter, kept until the scan passes it. Without this, one quotation mark at the end of
  // the document would be searched for again from every tag before it.
  const ahead = new Map<string, number>()
  const find = (needle: string, from: number) => {
    const known = ahead.get(needle)
    if (known !== undefined && (known === -1 || known >= from)) return known
    const at = html.indexOf(needle, from)
    ahead.set(needle, at)
    return at
  }
  /** The index after the tag's closing bracket. A bracket inside a quoted attribute does not close it. */
  const afterTag = (from: number) => {
    let at = from
    for (;;) {
      const close = find(">", at)
      if (close === -1) return html.length
      const double = find("\"", at)
      const single = find("'", at)
      const open = double === -1 ? single : single === -1 ? double : Math.min(double, single)
      if (open === -1 || open > close) return close + 1
      // A quotation mark opens a value only after an equals sign. In title=Don't it is a letter of the value.
      if (!/=\s{0,8}$/u.test(html.slice(Math.max(from, open - 9), open))) {
        at = open + 1
        continue
      }
      const end = find(html[open]!, open + 1)
      if (end === -1) return close + 1
      at = end + 1
    }
  }
  let at = 0
  while (at < html.length) {
    const open = find("<", at)
    if (open === -1) {
      out.push(decode(html.slice(at)))
      break
    }
    out.push(decode(html.slice(at, open)))
    if (html.startsWith("<!--", open)) {
      const end = find("-->", open + 4)
      at = end === -1 ? html.length : end + 3
      continue
    }
    const [, slash, name] = /^<(\/?)([a-z][a-z0-9-]{0,30})/iu.exec(html.slice(open, open + 34)) ?? []
    if (!name) {
      if (/[!?/]/u.test(html[open + 1] ?? "")) at = afterTag(open + 1)
      else {
        out.push("<")
        at = open + 1
      }
      continue
    }
    const tag = name.toLowerCase()
    at = afterTag(open + 1)
    if (!inline.has(tag)) out.push("\n")
    if (slash || !silent.has(tag) || html[at - 2] === "/") continue
    const closing = new RegExp(`</${tag}[\\s/>]`, "giu")
    closing.lastIndex = at
    const end = closing.exec(html)
    if (!end) break
    at = afterTag(end.index + 1)
  }
  return out.join("")
}
