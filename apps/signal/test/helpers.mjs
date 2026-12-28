import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { main } from "../signal.mjs"

export const URL_A = "https://a.test/feed.xml"
export const day = (n, hour = 12) => new Date(Date.UTC(2026, 0, n, hour)).toISOString()

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
export const atom = (items) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title>${items.map((i) =>
  `<entry><id>${xml(i.id)}</id><title>${xml(i.title ?? i.id)}</title><link href="${xml(i.url ?? `https://a.test/${encodeURIComponent(i.id)}`)}"/>${
    i.date === null ? "" : `<${i.field ?? "published"}>${i.date ?? day(1)}</${i.field ?? "published"}>`}<content type="html">${xml(xml(i.text ?? `Text of ${i.id}.`))}</content></entry>`).join("")}</feed>`

/** A Signal with its own directory, a controllable clock and in-memory sites. Everything else is the real program. */
export const bench = (t, sources) => {
  const dir = mkdtempSync(join(tmpdir(), "signal-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pages = new Map()
  let clock = day(10)
  const list = sources ?? [{ id: "a", name: "Acme", kind: "feed", role: "publisher", url: URL_A }]
  const watch = join(dir, "signal.json")
  const io = {
    now: () => new Date(clock),
    get: async (url, options = {}) => {
      await options.hop?.(url)
      const page = pages.get(url)
      if (page === undefined && url.endsWith("/robots.txt")) return { status: 404, etag: null, modified: null, body: Buffer.alloc(0) }
      if (page === undefined) throw new Error("connect ECONNREFUSED")
      if (page instanceof Error) throw page
      if (typeof page === "number") return { status: page, etag: null, modified: null, body: Buffer.alloc(0) }
      if (page.etag && options.etag === page.etag) return { status: 304, etag: page.etag, modified: null, body: Buffer.alloc(0) }
      return { status: 200, etag: page.etag ?? null, modified: null, body: Buffer.from(page.body ?? page), url: page.url ?? url, moved: page.moved ?? false }
    }
  }
  const run = async (...args) => {
    const out = []
    const err = []
    const code = await main([...args, "--dir", join(dir, "record"), "--watch", watch], { ...io, out: (x) => out.push(x), err: (x) => err.push(x) })
    return { code, out: out.join("\n"), err: err.join("\n") }
  }
  const edition = async (at) => {
    clock = at
    const { out } = await run("run", "--json")
    return JSON.parse(out)
  }
  return { dir, record: join(dir, "record"), watch, pages, run, edition, at: (time) => { clock = time }, list }
}
