import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { atom, bench, day, URL_A } from "./helpers.mjs"

const setup = async (t) => {
  const b = bench(t, [{ id: "a", name: "Acme", kind: "feed", role: "publisher", url: URL_A }, { id: "hn", name: "HN", kind: "feed", role: "pointer", url: "https://hn.test/" }])
  writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
  b.pages.set("https://hn.test/", atom([{ id: "link", date: day(9) }]))
  b.pages.set(URL_A, atom([{ id: "v3", date: day(9) }, { id: "v2", text: "Limit is 10." }]))
  await b.edition(day(10))
  b.pages.set("https://hn.test/", atom([{ id: "link2", date: day(11) }, { id: "link", date: day(9) }]))
  b.pages.set(URL_A, atom([{ id: "v4", date: day(11), text: "Adds retries.\nWe do not support Windows. Speed is up to 5x that of Gadget in our tests." }, { id: "v3", date: day(9) }, { id: "v2", text: "Limit is 20." }]))
  b.at(day(11))
  await b.run("look")
  const preview = JSON.parse((await b.run("edition", "--preview", "--json")).out)
  const id = (title) => [...preview.entries, ...preview.pointers].find((e) => e.title === title).id
  const file = join(b.dir, "picks.json")
  const pick = async (...picks) => {
    writeFileSync(file, JSON.stringify({ picks: picks.map(([title, quote]) => ({ entry: title === null ? "nope" : id(title), quote })) }))
    return await b.run("edition", "--preview", "--picks", file)
  }
  return { b, id, file, pick }
}

test("picked entries come first with the chosen sentence, and verify checks them again", async (t) => {
  const { b, file, pick } = await setup(t)
  assert.deepEqual(await pick(["v2", "Limit is 20."], ["v4", "Speed is up to 5x that of Gadget in our tests."]).then(({ code, err }) => ({ code, err })), { code: 0, err: "" })
  const { out } = await b.run("edition", "--picks", file)
  assert.match(out, /Edited: Acme, v2[\s\S]*“Limit is 20\.”[\s\S]*New: Acme, v4[\s\S]*“Speed is up to 5x that of Gadget in our tests\.”/)
  assert.equal(out.match(/v4/g).length, 2, "a picked entry is not listed twice: its title and its address")
  assert.equal((await b.run("verify")).code, 0)
  const site = join(b.dir, "site")
  assert.equal((await b.run("site", site)).code, 0)
})

test("nothing but whole sentences from the entry's current text can be published", async (t) => {
  const { b, file, pick } = await setup(t)
  for (const [picks, reason] of [
    [[["v4", "Acme is the fastest."]], /does not contain this quote/],
    [[["v2", "Limit is 10."]], /does not contain this quote/],
    [[["v4", "support Windows."]], /whole sentences/],
    [[["v4", "Speed is up to 5x"]], /whole sentences/],
    [[["v4", "5"]], /whole sentences/],
    [[["v4", "adds retries."]], /does not contain this quote/],
    [[["v4", ""]], /"quote" is missing/],
    [[["v4", "x".repeat(421)]], /the limit is 420/],
    [[["v4", "Adds retries."], ["v4", "Adds retries."]], /picked twice/],
    [[["link2", "Text of link2."]], /nobody read the linked page/],
    [[[null, "x"]], /nope: no such entry/],
    [Array.from({ length: 6 }, () => ["v4", "Adds retries."]), /6 picks; the limit is 5/]
  ]) {
    const { code, err } = await pick(...picks)
    assert.equal(code, 1)
    assert.match(err, reason)
  }
  // One bad pick publishes nothing.
  await pick(["v4", "Adds retries."], ["v4", "Adds nothing."])
  assert.equal((await b.run("edition", "--picks", file)).code, 1)
  assert.equal(JSON.parse((await b.run("read", "--json")).out).id, "2026-01-10")
  writeFileSync(file, "[]")
  assert.match((await b.run("edition", "--picks", file)).err, /expected \{ "picks"/)
})

test("a pick cannot cut a sentence at a wrapped line, an ellipsis or an abbreviation", async (t) => {
  for (const [text, bad, good] of [
    ["Upgrade is not\nsafe on Windows.", ["Upgrade is not", "safe on Windows."], "Upgrade is not\nsafe on Windows."],
    ["The new build does not work with\nWindows 10.", ["Windows 10."], "The new build does not work with\nWindows 10."],
    ["Upgrade is safe... unless you use Windows.", ["Upgrade is safe..."], "Upgrade is safe... unless you use Windows."],
    ["It is safe... Not on Windows.", ["It is safe..."], "It is safe... Not on Windows."],
    ["It ships in ver. 3 only.", ["3 only."], "It ships in ver. 3 only."],
    ["Limit is 20 vs. 10.", ["10.", "Limit is 20 vs."], "Limit is 20 vs. 10."],
    ["It fails on some systems, e.g. Windows.", ["Windows."], "It fails on some systems, e.g. Windows."],
    ["feat: add retries\nfix(api): drop x", [], "feat: add retries"],
    ["Added retries\nRemoved Windows support", ["Removed Windows"], "Removed Windows support"]
  ]) {
    const b = bench(t)
    writeFileSync(b.watch, JSON.stringify({ sources: b.list }))
    b.pages.set(URL_A, atom([{ id: "v1", date: day(9), text }]))
    await b.run("look")
    const { id } = JSON.parse((await b.run("edition", "--preview", "--json")).out).entries[0]
    const file = join(b.dir, "picks.json")
    const pick = async (quote, entry = id) => {
      writeFileSync(file, JSON.stringify({ picks: [{ entry, quote }] }))
      return b.run("edition", "--preview", "--picks", file)
    }
    for (const quote of bad) assert.match((await pick(quote)).err, /whole sentences/, quote)
    assert.equal((await pick(good)).code, 0, good)
    const listed = await pick(good, [id])
    assert.equal(listed.code, 1)
    assert.match(listed.err, /without an "entry" id/)
  }
})
