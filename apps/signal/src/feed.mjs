/** RSS 2.0, RSS 1.0 and Atom parsing into items with stable keys. Pure. */
import { decodeEntities, element, htmlToText, sha256 } from "./text.mjs"

/** Parses XML into `{ name, attrs, children, text, start, end }`, the last two bounding its content. Never expands custom entities or reads a DTD. */
export const parseXml = (source) => {
  const root = { name: "", attrs: {}, children: [], text: "" }
  const stack = [root]
  let at = 0
  while (at < source.length) {
    const open = source.indexOf("<", at)
    const top = stack.at(-1)
    if (open === -1) break
    if (open > at) top.text += decodeEntities(source.slice(at, open))
    if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open + 9)
      if (end === -1) throw new Error("unclosed CDATA")
      top.text += source.slice(open + 9, end)
      at = end + 3
      continue
    }
    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open + 4)
      if (end === -1) throw new Error("unclosed comment")
      at = end + 3
      continue
    }
    if (source.startsWith("<!", open) && /^<!doctype[^>]*\[/i.test(source.slice(open, open + 400))) {
      throw new Error("inline DTD refused")
    }
    const match = /^<(\/?)([^\s/>?!]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/.exec(source.slice(open, open + 65_536))
    if (match === null) throw new Error("malformed tag")
    at = open + match[0].length
    const [, slash, name, rest] = match
    if (name === "") continue
    if (slash === "/") {
      if (top.name !== name) throw new Error(`</${name}> closes <${top.name}>`)
      stack.pop().end = open
      continue
    }
    const attrs = {}
    for (const [, key, a, b] of rest.matchAll(/(?:^|\s)([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[key] = decodeEntities(a ?? b)
    const node = { name, attrs, children: [], text: "", start: at, end: at }
    top.children.push(node)
    if (!rest.trimEnd().endsWith("/")) {
      if (stack.length > 200) throw new Error("nested too deeply")
      stack.push(node)
    }
  }
  if (stack.length !== 1) throw new Error(`<${stack.at(-1).name}> is not closed`)
  return root
}

const local = (node) => node.name.slice(node.name.indexOf(":") + 1).toLowerCase()
const all = (node, name) => node.children.filter((child) => local(child) === name)
const one = (node, ...names) => {
  for (const name of names) {
    const plain = node.children.find((child) => child.name.toLowerCase() === name)
    if (plain !== undefined) return plain
  }
  return undefined
}
const textOf = (node) => node === undefined ? "" : (node.text + node.children.map(textOf).join(" ")).trim()

/** A date without a time zone names no moment, so it counts as no date. Guessing one would differ between computers. */
const date = (value) => {
  if (!/\d:\d\d.*(?:Z|[+-]\d\d:?\d\d|\b(?:GMT|UTC?|[ECMP][SD]T))(?:\s*\(.*\))?\s*$/i.test(value.slice(0, 80))) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

const link = (value, base) => {
  if (value.trim() === "") return null
  try {
    const url = new URL(value, base)
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null
  } catch {
    return null
  }
}

/**
 * Items of a feed in document order. `key` is the publisher's identifier when present, else the link.
 * Throws when the document is not a feed, so a moved feed that now serves HTML is a failure and never an empty day.
 */
export const parseFeed = (source, base) => {
  // Said before parsing: HTML breaks XML rules early, and "</head> closes <meta>" would hide what went wrong.
  if (/^\s*(?:<!--[^]*?-->\s*)?<(?:!doctype\s+)?html[\s>]/i.test(source.slice(0, 2000))) throw new Error("not an RSS or Atom feed; the address serves a web page")
  const text = source.replace(/^\ufeff/, "")
  const root = parseXml(text).children.find((node) => ["rss", "feed", "rdf"].includes(local(node)))
  if (root === undefined) throw new Error("not an RSS or Atom feed")
  const atom = local(root) === "feed"
  const nodes = atom ? all(root, "entry") : [...all(root, "channel").flatMap((node) => all(node, "item")), ...all(root, "item")]
  // Atom can hold its text as elements. Their source keeps the word order that a parsed tree has lost.
  const rich = (node) => htmlToText(node?.attrs.type === "xhtml" ? text.slice(node.start, node.end) : textOf(node))
  const read = nodes.map((node) => {
    const links = all(node, "link")
    const alternate = links.find((l) => (l.attrs.rel ?? "alternate") === "alternate" && l.attrs.href) ?? links[0]
    const href = link(atom ? alternate?.attrs.href ?? "" : textOf(one(node, "link")) || textOf(one(node, "guid")), base)
    return {
      key: textOf(one(node, "id", "guid")),
      title: rich(one(node, "title")).replace(/\n/g, " "),
      url: href,
      published: date(textOf(one(node, "published", "pubdate", "dc:date", "issued"))),
      updated: date(textOf(one(node, "updated", "modified"))),
      text: rich(one(node, "content:encoded", "content", "description", "summary"))
    }
  })
  // An item with no identifier goes by its link. Several can link to one changelog page, so each also goes by its title
  // and then its text. `names` are those that mean only this item here, and the first is its key.
  const named = read.map((item) => item.key !== "" ? item : ({
    ...item,
    names: item.url === null ? [] : [item.url, `${item.url} ${item.title}`, `${item.url} ${item.title} ${sha256(item.text)}`]
  }))
  const uses = new Map()
  for (const { names = [] } of named) for (const name of names) uses.set(name, (uses.get(name) ?? 0) + 1)
  const items = new Map()
  for (const item of named) {
    if (item.names === undefined) {
      if (!items.has(item.key)) items.set(item.key, item)
      continue
    }
    const own = item.names.filter((name) => uses.get(name) === 1)
    const names = own.length > 0 ? own : item.names.slice(-1)
    if (names.length > 0 && !items.has(names[0])) items.set(names[0], { ...item, key: names[0], names })
  }
  return [...items.values()]
}

/** A web page as one item whose key is its own address. */
export const parsePage = (source, url) => {
  const part = (name) => {
    const found = element(source, name)
    return found === null ? null : source.slice(found[1], found[2])
  }
  const title = htmlToText(part("title") ?? "").replace(/\n/g, " ")
  const text = htmlToText(part("main") ?? part("body") ?? source)
  if (text.length < 40) throw new Error("the page has no readable text without JavaScript")
  return [{ key: url, title: title || url, url, published: null, updated: null, text }]
}

export const parseSource = (source, body) =>
  source.kind === "page" ? parsePage(body, source.url) : parseFeed(body, source.url)
