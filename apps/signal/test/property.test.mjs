import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { parseFeed } from "../src/feed.mjs"
import { compare } from "../src/edition.mjs"
import { diffText, htmlToText } from "../src/text.mjs"
import { atom, bench, day, URL_A } from "./helpers.mjs"

const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const SEED = Number(process.env.SIGNAL_SEED ?? 1)
const RUNS = Number(process.env.SIGNAL_RUNS ?? 40)

test("random histories: every claim is true of the publisher's real history, and every edition rebuilds", async (t) => {
  for (let run = 0; run < RUNS; run++) {
    const r = random(SEED * 1000 + run)
    const label = `SIGNAL_SEED=${SEED} run ${run}`
    const b = bench(t)
    writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
    const cap = 4 + Math.floor(r() * 5)
    // Half the feeds list the oldest item first.
    const flip = r() < 0.5
    const shown = () => atom(flip ? feed.toReversed() : feed)
    let feed = Array.from({ length: 3 }, (_, i) => ({ id: `i${3 - i}`, date: day(-i), text: `v0 of ${3 - i}` }))
    let made = 3
    // The truth: what the publisher did, by item, since the last look that succeeded.
    let did = new Map()
    let listed = new Map(feed.map((i) => [i.id, i.text]))
    let everSeen = new Set(listed.keys())
    b.pages.set(URL_A, shown())
    await b.edition(day(1, 1))
    for (let step = 0; step < 6; step++) {
      for (let k = Math.floor(r() * 4); k > 0; k--) {
        const x = r()
        const at = Math.floor(r() * feed.length)
        if (x < 0.4) feed = [{ id: `i${++made}`, date: new Date(Date.parse(day(2 + step, 0)) + made * 1000).toISOString(), text: `v0 of ${made}` }, ...feed].slice(0, cap)
        else if (x < 0.75 && feed.length > 0) feed = feed.map((i, n) => n === at ? { ...i, text: `v${step}.${k} of ${i.id}` } : i)
        else if (feed.length > 2) {
          did.set(feed[at].id, "removed")
          feed = feed.filter((_, n) => n !== at)
        }
      }
      const down = r() < 0.2
      b.pages.set(URL_A, down ? 502 : shown())
      const e = await b.edition(day(2 + step))
      assert.equal((await b.run("verify")).code, 0, label)
      if (down) {
        assert.deepEqual(e.entries, [], label)
        continue
      }
      const now = new Map(feed.map((i) => [i.id, i.text]))
      for (const entry of e.entries) {
        const { title, kind } = entry
        if (kind === "added") assert.ok(now.has(title) && !everSeen.has(title), `${label} ${kind} ${title}`)
        else if (kind === "edited") assert.ok(now.has(title) && listed.get(title) !== now.get(title), `${label} ${kind} ${title}`)
        else if (kind === "removed") assert.ok(!now.has(title) && did.get(title) === "removed", `${label} ${kind} ${title}`)
        else assert.fail(`${label} ${kind} ${title}`)
        if (kind !== "removed") assert.ok(now.get(title).includes(entry.quote), label)
      }
      // Nothing seen on both sides is missed.
      const told = new Set(e.entries.map((x) => x.title))
      if (!e.coverage[0].reset) {
        for (const [id, text] of now) if (!listed.has(id) || listed.get(id) !== text) assert.ok(told.has(id), `${label} missed ${id}`)
      }
      listed = now
      for (const id of now.keys()) everSeen.add(id)
      did = new Map()
    }
  }
})

test("reordering a feed is not a change", () => {
  const r = random(SEED)
  for (let n = 0; n < 300; n++) {
    const items = Array.from({ length: 1 + Math.floor(r() * 8) }, (_, i) => ({ key: `k${i}`, title: "t", text: `x${i}`, published: null, updated: null }))
    const mixed = [...items].sort(() => r() - 0.5)
    assert.deepEqual(compare(items, mixed, new Set()).changes, [])
  }
})

test("diffs always rebuild both sides, up to line breaks", () => {
  const r = random(SEED)
  const text = () => Array.from({ length: Math.floor(r() * 6) }, () => Array.from({ length: 1 + Math.floor(r() * 5) }, () => "abc"[Math.floor(r() * 3)]).join(" ")).join("\n")
  const flat = (s) => s.replace(/\s+/g, " ").trim()
  for (let n = 0; n < 2000; n++) {
    const [a, b] = [text(), text()]
    const parts = diffText(a, b)
    assert.equal(flat(parts.filter((p) => p.op !== "add").map((p) => p.text).join("")), flat(a), JSON.stringify([a, b]))
    assert.equal(flat(parts.filter((p) => p.op !== "del").map((p) => p.text).join("")), flat(b), JSON.stringify([a, b]))
  }
})

test("mangled feeds either parse or fail with a reason, quickly", () => {
  const r = random(SEED)
  const good = atom([{ id: "1", text: "<p>a</p>" }, { id: "2" }])
  const bits = ["<", ">", "\"", "'", "&", "<![CDATA[", "]]>", "<!--", "-->", "</", "/>", "&#0;", "&#xffffffff;", "\u0000", "<!DOCTYPE a [", "=", "\ud800"]
  const begun = performance.now()
  for (let n = 0; n < 3000; n++) {
    let s = good
    for (let k = 1 + Math.floor(r() * 4); k > 0; k--) {
      const at = Math.floor(r() * s.length)
      s = s.slice(0, at) + bits[Math.floor(r() * bits.length)] + s.slice(at + Math.floor(r() * 9))
    }
    try {
      for (const item of parseFeed(s, URL_A)) assert.equal(typeof item.key, "string")
    } catch (error) {
      assert.equal(error.constructor, Error, error.stack)
    }
    htmlToText(s)
  }
  for (const hostile of ["<a ".repeat(50_000), "<rss " + "a='".repeat(50_000), "<script>".repeat(50_000), "<!--".repeat(50_000), "&#".repeat(100_000)]) {
    htmlToText(hostile)
    try {
      parseFeed(hostile, URL_A)
    } catch {
      // Refusal is the expected answer; the time limit below is the assertion.
    }
  }
  assert.ok(performance.now() - begun < 20_000, `${performance.now() - begun} ms`)
})
