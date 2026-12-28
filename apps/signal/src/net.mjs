/** One guarded GET: HTTPS, public addresses only, bounded redirects, bytes and time. */
import { lookup } from "node:dns/promises"
import { request } from "node:https"
import { BlockList, isIP } from "node:net"
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib"

const blocked = new BlockList()
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]]) blocked.addSubnet(net, bits, "ipv4")
const global6 = new BlockList()
global6.addSubnet("2000::", 3, "ipv6")
const special6 = new BlockList()
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]]) special6.addSubnet(net, bits, "ipv6")

export const isPublicAddress = (address) => {
  if (isIP(address) === 4) return !blocked.check(address, "ipv4")
  return isIP(address) === 6 && global6.check(address, "ipv6") && !special6.check(address, "ipv6")
}

/** The address to connect to. One private answer among public ones is refused too, since it is how a name is aimed inward. */
export const choose = (host, answers) => {
  if (answers.length === 0 || answers.some(({ address }) => !isPublicAddress(address))) throw new Error(`${host} is not a public address`)
  return answers[0]
}

const LIMIT = 8 * 1024 * 1024
const UNPACKED = 32 * 1024 * 1024
const AGENT = "SmithersSignal/1.0"

const once = async (url, headers, timeout) => {
  if (url.protocol !== "https:") throw new Error(`${url.protocol}// refused; use https`)
  if (url.username !== "" || url.password !== "") throw new Error("credentials in a URL are refused")
  const host = url.hostname.replace(/^\[|\]$/g, "")
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  const target = choose(host, found)
  return await new Promise((resolve, reject) => {
    const req = request(url, {
      headers: { "user-agent": AGENT, "accept-encoding": "gzip, br", accept: "*/*", ...headers },
      signal: AbortSignal.timeout(timeout),
      // Connect to the address that was checked, so a second DNS answer cannot redirect the request.
      lookup: (_host, options, done) => options.all ? done(null, [target]) : done(null, target.address, target.family)
    }, (res) => {
      const chunks = []
      let size = 0
      res.on("data", (chunk) => {
        size += chunk.length
        if (size > LIMIT) req.destroy(new Error("larger than 8 MiB"))
        else chunks.push(chunk)
      })
      res.on("error", reject)
      res.on("end", () => {
        try {
          const raw = Buffer.concat(chunks)
          const options = { maxOutputLength: UNPACKED }
          const coding = res.headers["content-encoding"] ?? "identity"
          const body = raw.length === 0 || coding === "identity" ? raw
            : coding === "br" ? brotliDecompressSync(raw, options)
            : coding === "deflate" ? inflateSync(raw, options)
            : gunzipSync(raw, options)
          resolve({ status: res.statusCode, headers: res.headers, body })
        } catch (error) {
          reject(error.code === "ERR_BUFFER_TOO_LARGE" ? new Error("larger than 32 MiB unpacked") : error)
        }
      })
    })
    req.on("error", reject)
    req.end()
  })
}

/** Returns `{ status, etag, modified, body }`. Follows at most five redirects, rechecks every hop and calls `hop` before it. */
const host = (url) => new URL(url).hostname.replace(/^www\./, "")
/** The address that answered, when it belongs to another site than the one asked. */
export const elsewhere = (asked, answered) => answered !== undefined && host(asked) !== host(answered) ? answered : null

export const get = async (address, { etag, modified, timeout = 20_000, hop: visit } = {}) => {
  let url = new URL(address)
  let moved = true
  const headers = {}
  if (etag) headers["if-none-match"] = etag
  if (modified) headers["if-modified-since"] = modified
  for (let hop = 0; hop <= 5; hop++) {
    await visit?.(url)
    const res = await once(url, headers, timeout)
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      url = new URL(res.headers.location, url)
      moved &&= res.status === 301 || res.status === 308
      continue
    }
    return { status: res.status, etag: res.headers.etag ?? null, modified: res.headers["last-modified"] ?? null, body: res.body, url: url.href, moved }
  }
  throw new Error("more than five redirects")
}

/** Whether a robots.txt lets this agent read a path. The longest matching rule wins; a tie allows (RFC 9309). */
export const robotsAllow = (text, path) => {
  const groups = []
  let open = false
  for (const line of text.split(/\r\n?|\n/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*?)\s*(?:#.*)?$/i.exec(line) ?? []
    if (field === undefined) continue
    const name = field.toLowerCase()
    if (name === "user-agent") {
      if (!open) groups.push({ agents: [], rules: [] })
      groups.at(-1).agents.push(value.toLowerCase())
      open = true
    } else if (name === "allow" || name === "disallow") {
      open = false
      if (value !== "") groups.at(-1)?.rules.push({ allow: name === "allow", value })
    }
  }
  const mine = groups.filter((g) => g.agents.includes("smitherssignal"))
  const rules = (mine.length > 0 ? mine : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules)
  let best = { length: -1, allow: true }
  for (const { allow, value } of rules) {
    const end = value.endsWith("$")
    const parts = (end ? value.slice(0, -1) : value).split("*")
    if (matches(path, parts, end) && (value.length > best.length || (value.length === best.length && allow))) best = { length: value.length, allow }
  }
  return best.allow
}

/** Matches literal parts in order without a regular expression, so a hostile file cannot make it backtrack. */
const matches = (path, parts, end) => {
  if (!path.startsWith(parts[0])) return false
  let at = parts[0].length
  for (const [index, part] of parts.slice(1).entries()) {
    if (end && index === parts.length - 2) return path.length - part.length >= at && path.endsWith(part)
    const found = path.indexOf(part, at)
    if (found === -1) return false
    at = found + part.length
  }
  return !end || at === path.length
}

/** Refuses an address whose site asks programs not to read it. */
export const checkRobots = async (address, fetch = get) => {
  const url = new URL(address)
  const robots = await fetch(new URL("/robots.txt", url).href)
  if (robots.status >= 500) throw new Error("robots.txt is unavailable")
  if (robots.status === 200 && !robotsAllow(robots.body.toString("utf8"), url.pathname + url.search)) throw new Error("robots.txt asks programs not to read this page")
}

/** Reads a web page, asking robots.txt at every hop. A feed is published for programs, so `get` alone reads those. */
export const getPage = (address, options, fetch = get) => fetch(address, { ...options, hop: (url) => checkRobots(url, fetch) })
