import assert from "node:assert/strict"
import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { gunzipSync, gzipSync } from "node:zlib"
import { compare } from "../src/edition.mjs"
import { atom, bench, day, URL_A } from "./helpers.mjs"

const start = (t, sources) => {
  const b = bench(t, sources)
  writeFileSync(b.watch, JSON.stringify({ title: "Test", sources: b.list }))
  return b
}
const kinds = (edition) => edition.entries.map((e) => `${e.kind} ${e.title}`).sort()

test("the first edition shows recent items and claims no edits, additions or removals", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "new", date: day(9) }, { id: "old", date: day(1) }, { id: "undated", date: null }]))
  const e = await b.edition(day(10))
  assert.deepEqual(kinds(e), ["dated new"])
  assert.equal(e.entries[0].since, null)
  assert.equal(e.window.start, null)
})

test("an edited item shows both versions and the interval in which it changed", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "v1", text: "Retention is 30 days." }]))
  await b.edition(day(10))
  b.pages.set(URL_A, atom([{ id: "v1", text: "Retention is 7 days." }]))
  const e = await b.edition(day(11))
  assert.deepEqual(kinds(e), ["edited v1"])
  const [entry] = e.entries
  assert.equal(entry.since, day(10))
  assert.equal(entry.seen, day(11))
  assert.equal(entry.diff.filter((p) => p.op === "del").map((p) => p.text).join(""), "30")
  assert.equal(entry.diff.filter((p) => p.op === "add").map((p) => p.text).join(""), "7")
  const { out } = await b.run("read")
  assert.match(out, /Acme changed this between 2026-01-10 12:00 and 2026-01-11 12:00 UTC\./)
})

test("an item missing from between two survivors was removed; one that aged off the end was not", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "4" }, { id: "3" }, { id: "2" }, { id: "1" }]))
  await b.edition(day(10))
  b.pages.set(URL_A, atom([{ id: "5" }, { id: "4" }, { id: "2" }]))
  assert.deepEqual(kinds(await b.edition(day(11))), ["added 5", "removed 3"])
})

test("a removed item that comes back unchanged inside one edition is no news; across editions it is back", async (t) => {
  const b = start(t)
  const full = atom([{ id: "3" }, { id: "2" }, { id: "1" }])
  const cut = atom([{ id: "3" }, { id: "1" }])
  b.pages.set(URL_A, full)
  await b.edition(day(10))
  for (const [page, at] of [[cut, day(11, 1)], [full, day(11, 2)]]) {
    b.pages.set(URL_A, page)
    b.at(at)
    await b.run("look")
  }
  assert.deepEqual(JSON.parse((await b.run("edition", "--json")).out).entries, [])
  b.pages.set(URL_A, cut)
  assert.deepEqual(kinds(await b.edition(day(12))), ["removed 2"])
  b.pages.set(URL_A, full)
  assert.deepEqual(kinds(await b.edition(day(13))), ["restored 2"])
})

test("an item dated long before the previous look is listed late, not presented as that day's news", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1", date: day(9) }]))
  await b.edition(day(10))
  b.pages.set(URL_A, atom([{ id: "2", date: day(2) }, { id: "1", date: day(9) }]))
  const e = await b.edition(day(11))
  assert.equal(e.entries[0].late, true)
  assert.match((await b.run("read")).out, /2026-01-02 {2}2 {2}listed late/)
})

test("a failed source is reported unread, keeps its last good time, and never reads as no change", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }]))
  await b.edition(day(10))
  for (const [bad, reason] of [[new Error("timed out"), "timed out"], [503, "HTTP 503"], ["<!doctype html><html><body><p>moved</p></body></html>", "not an RSS or Atom feed; the address serves a web page"]]) {
    b.pages.set(URL_A, bad)
    b.at(day(11))
    const { code, out } = await b.run("run")
    assert.equal(code, 1)
    assert.match(out, /Read 0 of 1 sources\. Nothing is known\./)
    assert.ok(out.replace(/\s+/g, " ").includes(`Not read: ${reason}. Last read 2026-01-10 12:00 UTC.`), out)
  }
})

test("a change made while a source was unreadable is dated from the last good look", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1", text: "a" }]))
  await b.edition(day(10))
  b.pages.set(URL_A, 500)
  await b.edition(day(11))
  b.pages.set(URL_A, atom([{ id: "1", text: "b" }]))
  const e = await b.edition(day(12))
  assert.equal(e.entries[0].since, day(10))
})

test("a feed replaced wholesale supports no claim; a busy feed that turned over is flagged as incomplete", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "a", date: day(8) }, { id: "b", date: day(7) }]))
  await b.edition(day(10))
  b.pages.set(URL_A, atom([{ id: "x", date: day(3) }, { id: "y", date: day(2) }]))
  const reset = await b.edition(day(11))
  assert.deepEqual(reset.entries, [])
  assert.equal(reset.coverage[0].reset, true)
  b.pages.set(URL_A, atom([{ id: "p", date: day(12) }, { id: "q", date: day(11) }]))
  const gap = await b.edition(day(12))
  assert.deepEqual(kinds(gap), ["added p", "added q"])
  assert.equal(gap.coverage[0].gap, true)
})

test("a shared link is a pointer and never an entry", async (t) => {
  const b = start(t, [{ id: "hn", name: "Hacker News", kind: "feed", role: "pointer", url: URL_A }])
  b.pages.set(URL_A, atom([{ id: "1", date: day(9) }]))
  const e = await b.edition(day(10))
  assert.deepEqual(e.entries, [])
  assert.equal(e.pointers.length, 1)
  assert.match((await b.run("read")).out, /Shared links, not read/)
})

test("an update time is described as an update time", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1", date: day(9), field: "updated" }]))
  const e = await b.edition(day(10))
  assert.equal(e.entries[0].datedBy, "updated")
})

test("304 answers count as a look and as no change", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, { body: atom([{ id: "1" }]), etag: "\"1\"" })
  await b.edition(day(10))
  const e = await b.edition(day(11))
  assert.deepEqual(e.entries, [])
  assert.equal(e.coverage[0].seen, 1)
  assert.equal(e.coverage[0].last, day(11))
})

test("changing a source's address starts a new record instead of reporting everything as changed", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1", date: day(9) }]))
  await b.edition(day(10))
  const next = "https://b.test/feed.xml"
  writeFileSync(b.watch, JSON.stringify({ sources: [{ ...b.list[0], url: next }] }))
  b.pages.set(next, atom([{ id: "2", date: day(10) }]))
  assert.deepEqual(kinds(await b.edition(day(11))), ["dated 2"])
})

test("verify passes on an untouched record and names what was tampered with", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1", text: "one" }]))
  await b.edition(day(10))
  b.pages.set(URL_A, atom([{ id: "1", text: "two" }]))
  const e = await b.edition(day(11))
  assert.equal((await b.run("verify")).code, 0)
  assert.equal((await b.run("verify", "2026-01-10")).code, 0)

  const file = join(b.record, "editions", `${e.id}.json`)
  const original = readFileSync(file, "utf8")
  writeFileSync(file, original.replace("two", "ten"))
  const { code, err } = await b.run("verify")
  assert.equal(code, 1)
  assert.match(err, /does not match its record: entries/)
  writeFileSync(file, original.replace("\"title\": \"Test\"", "\"title\": \"Forged\""))
  assert.match((await b.run("verify")).err, /was altered after publishing/)
  writeFileSync(file, original)

  const shard = join(b.record, "snapshots", e.entries[0].snapshot.slice(0, 2), `${e.entries[0].snapshot}.gz`)
  const bytes = readFileSync(shard)
  writeFileSync(shard, gzipSync(atom([{ id: "1", text: "ten" }])))
  await assert.rejects(b.run("verify"), /was altered/)
  writeFileSync(shard, bytes)

  const ledger = join(b.record, "ledger.jsonl")
  writeFileSync(ledger, readFileSync(ledger, "utf8").replace(day(10), day(9)))
  await assert.rejects(b.run("verify"), /ledger line 1 was altered/)
})

test("a crash in the middle of an append loses only the torn line", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1", text: "one" }]))
  await b.edition(day(10))
  const ledger = join(b.record, "ledger.jsonl")
  appendFileSync(ledger, "{\"at\":\"2026-01-1")
  const torn = readFileSync(ledger, "utf8")
  await b.run("verify")
  assert.equal(readFileSync(ledger, "utf8"), torn, "a reader leaves an append in progress alone")
  b.pages.set(URL_A, atom([{ id: "1", text: "two" }]))
  assert.deepEqual(kinds(await b.edition(day(11))), ["edited 1"])
  assert.equal((await b.run("verify")).code, 0)
})

test("two runs cannot write one record, and a dead run's lock is taken over", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }]))
  await b.edition(day(10))
  writeFileSync(join(b.record, "lock"), String(process.pid))
  await assert.rejects(b.run("look"), /another signal run/)
  writeFileSync(join(b.record, "lock"), "999999999")
  assert.equal((await b.run("look")).code, 0)
  assert.ok(!readdirSync(b.record).includes("lock"))
})

test("a second edition on one day gets its own number, and nothing new to read is refused", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }]))
  assert.equal((await b.edition(day(10))).id, "2026-01-10")
  await assert.rejects(b.run("edition"), /nothing read since edition 2026-01-10/)
  assert.equal((await b.edition(day(10, 13))).id, "2026-01-10-2")
  assert.equal((await b.edition(day(11))).record.from, (JSON.parse((await b.run("read", "2026-01-10-2", "--json")).out)).record.to)
})

test("several looks in one edition settle to the net change, with true times and the snapshot that holds the quote", async (t) => {
  const item = (text) => atom([{ id: "3", date: day(9) }, { id: "2", date: day(9), text }, { id: "1", date: day(9) }])
  const none = atom([{ id: "3", date: day(9) }, { id: "1", date: day(9) }])
  for (const [name, before, looks, want] of [
    ["edited twice", [item("a")], [item("b"), item("c")], { kind: "edited", since: day(10), seen: day(12), quote: "c" }],
    ["edited then removed", [item("a")], [item("b"), none], { kind: "removed", since: day(11), seen: day(12), quote: "b" }],
    ["edited and put back", [item("a")], [item("b"), item("a")], undefined],
    ["added, dropped and added again", [none], [item("a"), none, item("a")], { kind: "added", since: day(10), seen: day(13) }],
    ["added then edited", [none], [item("a"), item("b")], { kind: "added", since: day(10), seen: day(12), quote: "b" }],
    ["added then removed", [none], [item("a"), none], { kind: "removed", since: day(10), seen: day(12), quote: "a", brief: true }],
    ["first edition, edited", [], [item("a"), item("b")], { kind: "edited", since: day(11), seen: day(12), quote: "b" }],
    ["first edition, removed and put back", [], [item("a"), none, item("a")], { kind: "dated", since: null, seen: day(11), quote: "a" }]
  ]) {
    const b = start(t)
    for (const page of before) {
      b.pages.set(URL_A, page)
      await b.edition(day(10))
    }
    for (const [n, page] of looks.entries()) {
      b.pages.set(URL_A, page)
      b.at(day(11 + n))
      await b.run("look")
    }
    const { entries } = JSON.parse((await b.run("edition", "--json")).out)
    const got = entries.find((e) => e.title === "2")
    if (want === undefined) assert.equal(got, undefined, name)
    else {
      assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, got[k]])), want, name)
      const file = join(b.record, "snapshots", got.snapshot.slice(0, 2), `${got.snapshot}.gz`)
      assert.ok(gunzipSync(readFileSync(file)).toString().includes(`>${got.quote}<`), `${name}: the receipt's snapshot holds the quote`)
    }
    assert.equal((await b.run("verify")).code, 0, name)
  }
})

test("an item that returned and was then edited is back, not edited since a time it was absent", async (t) => {
  const b = start(t)
  const page = (...ids) => atom(ids.map(([id, text]) => ({ id, text, date: day(8) })))
  b.pages.set(URL_A, page(["2", "v1"], ["x", "v1"], ["1", "a"]))
  await b.edition(day(8))
  b.pages.set(URL_A, page(["2", "v1"], ["1", "a"]))
  await b.edition(day(9))
  for (const [n, text] of [[10, "v1"], [11, "v2"]]) {
    b.pages.set(URL_A, page(["2", "v1"], ["x", text], ["1", "a"]))
    b.at(day(n))
    await b.run("look")
  }
  assert.deepEqual(kinds(JSON.parse((await b.run("edition", "--json")).out)), ["restored x"])
})

test("a feed that empties is reported, never read as no change", async (t) => {
  for (const items of [[{ id: "1" }], [{ id: "2" }, { id: "1" }]]) {
    const b = start(t)
    b.pages.set(URL_A, atom(items))
    await b.edition(day(10))
    b.pages.set(URL_A, atom([]))
    const e = await b.edition(day(11))
    assert.equal(e.coverage[0].reset, true)
    assert.match((await b.run("read")).out, /1 list replaced\.[\s\S]*nothing\s+is\s+claimed/)
  }
})

test("a date without a time zone is no date, so an edition is the same on every computer", async (t) => {
  const zone = process.env.TZ
  t.after(() => zone === undefined ? delete process.env.TZ : process.env.TZ = zone)
  for (const TZ of ["Asia/Tokyo", "UTC"]) {
    process.env.TZ = TZ
    const b = start(t)
    b.pages.set(URL_A, atom([{ id: "0", date: day(9) }]))
    await b.edition(day(10))
    b.pages.set(URL_A, atom([{ id: "1", date: "2026-01-10T09:00:00" }, { id: "0", date: day(9) }]))
    assert.equal((await b.edition(day(11))).entries[0].dated, null)
  }
})

test("a clock that moved backwards is refused before anything is recorded", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }]))
  await b.edition(day(11))
  b.at(day(10))
  await assert.rejects(b.run("look"), /the clock reads 2026-01-10/)
  assert.equal((await b.run("verify")).code, 0)
})

test("if publishing stops between the seal and the file, the next run covers the same looks", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1", text: "a" }]))
  await b.edition(day(10))
  b.pages.set(URL_A, atom([{ id: "1", text: "b" }]))
  await b.edition(day(11))
  rmSync(join(b.record, "editions", "2026-01-11.json"))
  const again = JSON.parse((await b.run("edition", "--json")).out)
  assert.deepEqual([again.id, ...kinds(again)], ["2026-01-11", "edited 1"])
  assert.equal((await b.run("verify")).code, 0)
})

test("same-day editions keep their order past ten", async (t) => {
  const b = start(t)
  for (let n = 0; n < 11; n++) {
    b.pages.set(URL_A, atom([{ id: "1", text: `v${n}` }]))
    await b.edition(day(10, n))
  }
  const site = join(b.dir, "site")
  await b.run("site", site)
  assert.deepEqual(JSON.parse(readFileSync(join(site, "api/archive"), "utf8")), ["2026-01-10", ...Array.from({ length: 10 }, (_, k) => `2026-01-10-${k + 2}`)])
})

test("a very long feed compares without exhausting the stack", () => {
  const last = Array.from({ length: 200_000 }, (_, i) => ({ key: `k${i}`, title: "t", text: "x", published: null, updated: null }))
  assert.equal(compare(last, last.filter((_, i) => i !== 1), new Set()).changes.length, 1)
})

test("a source that failed and then recovered inside one edition is not listed as unread", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }]))
  await b.edition(day(10))
  b.pages.set(URL_A, 500)
  b.at(day(11))
  await b.run("look")
  b.pages.set(URL_A, atom([{ id: "1" }]))
  const e = await b.edition(day(12))
  assert.deepEqual([e.coverage[0].failures, e.coverage[0].looks, e.coverage[0].seen], [0, 2, 1])
})

test("a look cut out of the ledger is noticed", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }]))
  await b.edition(day(10))
  await b.edition(day(11))
  const ledger = join(b.record, "ledger.jsonl")
  writeFileSync(ledger, readFileSync(ledger, "utf8").split("\n").filter((_, n) => n !== 1).join("\n"))
  await assert.rejects(b.run("verify"), /ledger line 2 was altered/)
})

test("only a gap in a feed's own order is a removal", () => {
  const item = (key, date) => ({ key, title: key, text: key, published: date === null ? null : day(date), updated: null })
  const gone = (last, ...keep) => compare(last, [...last.filter((i) => keep.includes(i.key)), item("new", 20)], new Set()).changes.filter((c) => c.kind === "removed").map((c) => c.item.key)
  const down = [item("d", 4), item("c", 3), item("b", 2), item("a", 1)]
  assert.deepEqual(gone(down, "c", "b", "a"), ["d"], "the newest was taken out")
  assert.deepEqual(gone(down, "d", "c"), [], "the oldest aged off")
  assert.deepEqual(gone(down.toReversed(), "d", "c"), [], "the oldest aged off a feed listed oldest first")
  assert.deepEqual(gone(down.toReversed(), "d", "b", "a"), ["c"])
  const pinned = [item("pin", 1), item("d", 5), item("c", 4), item("b", 3)]
  assert.deepEqual(gone(pinned, "d", "c", "b"), [], "an old item was unpinned")
  assert.deepEqual(gone(pinned, "pin", "d", "c"), [], "an item aged off below a pinned one")
  const bare = ["x", "y", "z"].map((key) => item(key, null))
  assert.deepEqual(gone(bare, "x", "z"), ["y"])
  assert.deepEqual(gone(bare, "y", "z"), [], "undated, so the first may be the oldest")
})

test("an edition from other rules is named, not called altered", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }]))
  const e = await b.edition(day(10))
  writeFileSync(join(b.record, "editions", `${e.id}.json`), JSON.stringify({ ...e, version: 1 }))
  await assert.rejects(b.run("verify"), /made by rules 1; this program has rules 2/)
})

test("an item is Back only when it was reported removed", async (t) => {
  const b = start(t)
  const list = (...ids) => atom(ids.map((id) => ({ id: String(id), date: day(id) })))
  const see = async (page, at) => {
    b.pages.set(URL_A, page)
    b.at(at)
    await b.run("look")
  }
  const next = async () => kinds(JSON.parse((await b.run("edition", "--json")).out))
  await see(list(5, 4, 3, 2, 1), day(10))
  await next()
  await see(list(5, 4, 3), day(11))
  await see(list(5, 4, 3, 2, 1), day(12))
  assert.deepEqual(await next(), [], "a page that shrank and grew again")
  await see(list(), day(13))
  await see(list(5, 4, 3, 2, 1), day(14))
  assert.deepEqual(await next(), [], "a list that emptied and filled again")
  // The report of a removal outlives any number of editions between it and the return.
  await see(list(5, 3, 2, 1), day(15))
  assert.deepEqual(await next(), ["removed 4"])
  await see(list(6, 5, 3, 2, 1), day(16))
  assert.deepEqual(await next(), ["added 6"])
  await see(list(7, 6, 5, 3, 2, 1), day(17))
  assert.deepEqual(await next(), ["added 7"])
  await see(list(7, 6, 5, 4, 3, 2, 1), day(18))
  assert.deepEqual(await next(), ["restored 4"])
  await see(list(7, 6, 5), day(19))
  await see(list(7, 6, 5, 4), day(20))
  assert.deepEqual(await next(), [], "the report ended when the item came back")
  await see(list(7, 6, 4), day(21))
  await see(list(7, 6, 4), day(22))
  assert.deepEqual(await next(), ["removed 5"])
  await see(list(7, 6, 4), day(23))
  await see(list(7, 6, 5, 4), day(24))
  assert.deepEqual(await next(), ["restored 5"], "looks that saw no change keep the report")
  await see(list(7, 5, 4), day(25))
  assert.deepEqual(await next(), ["removed 6"])
  for (const [n, page] of [[26, list(2, 1)], [27, list(7, 6, 5)], [28, list(7)], [29, list(7, 6)]]) await see(page, day(n))
  assert.deepEqual(await next(), [], "a replaced list ends the report")
  assert.equal((await b.run("verify")).code, 0)
})

test("a list whose dates give no order loses items at either end without a removal", async (t) => {
  const b = start(t)
  b.pages.set(URL_A, atom([{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }]))
  await b.edition(day(10))
  b.pages.set(URL_A, atom([{ id: "2" }, { id: "3" }, { id: "4" }, { id: "5" }]))
  assert.deepEqual(kinds(await b.edition(day(11))), ["added 5"])
})

const rss = (...items) => `<rss version="2.0"><channel><title>t</title>${items.map(([title, text = `${title} notes.`]) =>
  `<item><title>${title}</title><link>https://a.test/changelog</link><description>${text}</description></item>`).join("")}</channel></rss>`

test("items without an identifier keep who they are as others come to share their link", async (t) => {
  for (const [name, looks, wanted] of [
    ["one becomes two", [[["v1"]], [["v2"], ["v1"]]], ["added v2"]],
    ["two become one", [[["v2"], ["v1"]], [["v2"]]], []],
    ["one becomes two and one again", [[["v1"]], [["v2"], ["v1"]], [["v2"]]], ["added v2"]],
    ["one of three is taken out", [[["v3"], ["v2"], ["v1"]], [["v3"], ["v1"]]], ["removed v2"]],
    ["a shared title", [[["Update", "One."], ["Other"]], [["Update", "Two."], ["Update", "One."], ["Other"]]], ["added Update"]],
    ["an edit", [[["v2"], ["v1"]], [["v2"], ["v1", "Changed."]]], ["edited v1"]]
  ]) {
    const b = start(t)
    b.pages.set(URL_A, rss(...looks[0]))
    await b.edition(day(10))
    for (const [index, look] of looks.slice(1).entries()) {
      b.pages.set(URL_A, rss(...look))
      b.at(day(11 + index))
      await b.run("look")
    }
    assert.deepEqual(kinds(JSON.parse((await b.run("edition", "--json")).out)), wanted, name)
    assert.equal((await b.run("verify")).code, 0)
  }
})

test("the present order of the watch list decides the order of an edition", async (t) => {
  const second = { id: "b", name: "Beta", kind: "feed", role: "publisher", url: "https://b.test/feed.xml" }
  const b = bench(t)
  const see = async (at, sources, text) => {
    writeFileSync(b.watch, JSON.stringify({ sources }))
    for (const { url } of sources) b.pages.set(url, atom([{ id: "1", text }]))
    b.at(at)
    await b.run("look")
  }
  await see(day(10), [b.list[0], second], "x")
  await b.run("edition")
  await see(day(11), [b.list[0], second], "y")
  await see(day(12), [second, b.list[0]], "z")
  assert.deepEqual(JSON.parse((await b.run("edition", "--json")).out).entries.map((e) => e.source), ["b", "a"])
})
