/** The watch list, and turning an address a person pastes into a source. */
import { parseFeed, parsePage } from "./feed.mjs"
import { checkRobots, elsewhere } from "./net.mjs"
import { clean } from "./term.mjs"
import { decodeEntities } from "./text.mjs"

const KINDS = ["feed", "page"]
const ROLES = ["publisher", "pointer"]

export const readWatch = (text, path = "watch list") => {
  let watch
  try {
    watch = JSON.parse(text)
  } catch (error) {
    throw new Error(`${path} is not JSON: ${error.message}`)
  }
  if (!Array.isArray(watch?.sources) || watch.sources.length === 0) throw new Error(`${path} lists no sources`)
  const ids = new Set()
  for (const [index, source] of watch.sources.entries()) {
    const at = `${path}, source ${index + 1}`
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(source?.id ?? "")) throw new Error(`${at}: "id" needs lowercase letters, digits and hyphens`)
    if (ids.has(source.id)) throw new Error(`${at}: "${source.id}" appears twice`)
    ids.add(source.id)
    if (typeof source.name !== "string" || source.name.trim() === "") throw new Error(`${at}: "name" is missing`)
    if (!KINDS.includes(source.kind)) throw new Error(`${at}: "kind" is one of ${KINDS.join(", ")}`)
    if (!ROLES.includes(source.role)) throw new Error(`${at}: "role" is one of ${ROLES.join(", ")}`)
    if (!URL.canParse(source.url) || new URL(source.url).protocol !== "https:") throw new Error(`${at}: "url" must start with https://`)
  }
  return {
    title: typeof watch.title === "string" ? watch.title : "Signal",
    about: typeof watch.about === "string" ? watch.about : "",
    sources: watch.sources.map(({ id, name, kind, role, url }) => ({ id, name, kind, role, url }))
  }
}

const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "source"

/** Resolves an address to a source: a GitHub repository, a feed, a page that names its feed, or the page itself. */
export const discover = async (address, get, taken = new Set()) => {
  const typed = /^[a-z]+:\/\//i.test(address) ? address : `https://${address}`
  if (!URL.canParse(typed)) throw new Error(`${address} is not an address`)
  const url = new URL(typed)
  const repo = url.hostname === "github.com" ? /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?(?:releases\/?)?$/.exec(url.pathname) : null
  if (repo !== null) url.pathname = `/${repo[1]}/${repo[2]}/releases.atom`
  const unique = (base) => {
    let id = slug(base)
    for (let n = 2; taken.has(id); n++) id = `${slug(base).slice(0, 60)}-${n}`
    return id
  }
  const load = async (href) => {
    const answer = await get(href)
    if (answer.status !== 200) throw new Error(`${href} answered HTTP ${answer.status}`)
    return { ...answer, body: answer.body.toString("utf8") }
  }
  const asked = url.href
  const { body, url: answered = asked, moved } = await load(asked)
  // An address that moved to another site for good is watched there, under that site's name.
  const from = moved ? elsewhere(asked, answered) : null
  if (from !== null) url.href = from
  const make = (kind, href, name) => ({ id: unique(name), name, kind, role: "publisher", url: href })
  const host = url.hostname.replace(/^www\./, "")
  try {
    const items = parseFeed(body, url.href)
    return { source: make("feed", url.href, repo?.[2] ?? host), items: items.length, asked, from }
  } catch {
    // Not a feed. It may be a page that names one.
  }
  for (const [tag] of body.matchAll(/<link\b[^>]{0,1000}>/gi)) {
    if (!/type\s*=\s*["']?application\/(?:rss|atom)\+xml/i.test(tag) || !/rel\s*=\s*["']?[^"'>]*alternate/i.test(tag)) continue
    const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const feed = href === null ? "" : new URL(decodeEntities(href[1] ?? href[2] ?? href[3]), url).href
    try {
      return { source: make("feed", feed, host), items: parseFeed((await load(feed)).body, feed).length, asked, from }
    } catch {
      // A page can name a feed that is gone. Try the next one, then the page itself.
    }
  }
  const [item] = parsePage(body, url.href)
  await checkRobots(answered, get)
  return { source: make("page", url.href, clean(item.title).trim().slice(0, 60) || host), items: 1, asked, from }
}
