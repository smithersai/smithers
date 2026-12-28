import assert from "node:assert/strict"
import { test } from "node:test"
import { citations, decide, diff, unstated, type Ground, type Proposal } from "../src/ledger.ts"

const ground = (found: number[], fresh: number[], lost: number[] = [], news = [...fresh, ...lost]): Ground => ({
  found: new Set(found),
  fresh: new Set(fresh),
  lost: new Set(lost),
  news: new Set(news),
  quotes: new Map(found.map((id) => [id, "It said 5, then 6."])),
  question: "What is it?"
})
const propose = (answer: string, ...because: number[]): Proposal => ({ answer, because, reason: "" })

test("the first answer must cite located quotes", () => {
  assert.equal(decide(undefined, propose("It is 5 [1]."), ground([1], [1])).outcome, "first")
  for (const answer of ["It is 5.", "It is 5 [2].", "It is 5 [1] [2].", ""]) {
    const decision = decide(undefined, propose(answer, 1), ground([1], [1]))
    assert.equal(decision.outcome, "unsupported", answer)
    assert.equal(decision.text, "")
  }
})

test("a rewrite without a new or lost source is discarded", () => {
  const current = "It is 5 [1]."
  assert.equal(decide(current, propose("The value is five [1].", 1), ground([1, 2], [2])).outcome, "reworded")
  assert.equal(decide(current, propose("The value is six [1].", 2), ground([1, 2], [2])).outcome, "reworded")
  assert.equal(decide(current, propose("The value is six [2]."), ground([1, 2], [2])).outcome, "reworded")
  assert.equal(decide(current, propose("", 2), ground([1, 2], [2])).outcome, "held")
  assert.equal(decide(current, propose("it is  5 [1].", 2), ground([1, 2], [2])).outcome, "held")
})

test("a new source changes the answer when it is cited, and a lost one when it is dropped", () => {
  const current = "It is 5 [1]."
  assert.deepEqual(decide(current, propose("It is 6 [2].", 2), ground([1, 2], [2])), {
    outcome: "changed",
    text: "It is 6 [2].",
    because: [2]
  })
  assert.deepEqual(decide(current, propose("It was 5 [3].", 1), ground([3], [], [1])).because, [1])
  assert.equal(decide(current, propose("It is 6 [1] [2].", 2), ground([2], [2], [1])).outcome, "unsupported")
})

test("evidence weighed before and rejected cannot change the answer on its own", () => {
  const current = "It is 5 [1]."
  const world = ground([1, 2, 3], [2, 3], [], [3])
  assert.equal(decide(current, propose("It is 6 [2].", 2), world).outcome, "reworded")
  assert.deepEqual(decide(current, propose("It is 6 [2] [3].", 2, 3), world).because, [2, 3])
})

test("every number in an answer must be in a passage it cites", () => {
  const world = { quotes: new Map([[1, "Updates are available for 26.x and 24.x."], [2, "v24, end 2028-04-30, 1,000,000 users, $5.00"]]), question: "Is 20.x safe?" }
  const missing = (answer: string) => unstated(answer, world)
  // The case a live pass produced: the date was only in the researcher's paraphrase.
  assert.deepEqual(missing("24.x gets fixes until April 30, 2028 [1]."), ["30", "2028"])
  assert.deepEqual(missing("24.x gets fixes until April 30, 2028 [1] [2]."), [])
  assert.deepEqual(missing("20.x is not listed. 1000000 users pay $5 [2]."), [])
  assert.deepEqual(missing("26.1 is safe [1], and so are 24,26 [1]."), ["26.1"])
  const decision = decide(undefined, propose("It ends in 2029 [1].", 1), ground([1], [1]))
  assert.equal(decision.outcome, "unsupported")
  assert.match(decision.problem!, /states 2029/)
  // Grouped numbers before a comma, years in brackets and full-width digits.
  const odd = { quotes: new Map([[1, "It allows 1,000,000 messages, as [2024] UKSC 3 says. \uff12\uff10\uff12\uff18"]]), question: "" }
  assert.deepEqual(unstated("It allowed 1,000,000, or 2,000,000, since 2024 and until 2028 [1].", odd), ["2000000"])
})

test("a rewrite that keeps few words is shown whole", () => {
  assert.deepEqual(diff("The only date known is for 27.", "Three releases get fixes for now: 22, 24 and 26."), [
    ["removed", "The only date known is for 27."],
    ["added", "Three releases get fixes for now: 22, 24 and 26."]
  ])
})

test("every combination of evidence, citation and stated cause keeps the ledger's promises", () => {
  // Three findings, each unlocated, located, fresh or lost, against every subset cited before, cited now, blamed
  // and not yet weighed.
  const subsets = Array.from({ length: 8 }, (_, mask) => [1, 2, 3].filter((id) => mask & (1 << (id - 1))))
  const choices = subsets.flatMap((now) => subsets.flatMap((because) => subsets.map((news) => [now, because, news] as const)))
  let checked = 0
  for (let state = 0; state < 64; state++) {
    const kind = (id: number) => (state >> (2 * (id - 1))) & 3
    const all = [1, 2, 3]
    for (const before of [undefined, ...subsets]) {
      const world = ground(
        all.filter((id) => kind(id) === 1 || kind(id) === 2),
        all.filter((id) => kind(id) === 2 && !before?.includes(id)),
        all.filter((id) => kind(id) !== 1 && kind(id) !== 2 && before?.includes(id))
      )
      const current = before && `Old ${before.map((id) => `[${id}]`).join("")}`
      for (const [now, because, news] of choices) {
          const next = decide(current, propose(`New ${now.map((id) => `[${id}]`).join("")}`, ...because), {
            ...world,
            news: new Set(news)
          })
          checked++
          const changed = next.outcome === "first" || next.outcome === "changed"
          // An answer that is not accepted leaves the text exactly as it was.
          if (!changed) assert.equal(next.text, current ?? "")
          else {
            assert.ok(citations(next.text).length > 0)
            assert.ok(citations(next.text).every((id) => world.found.has(id)))
          }
          if (next.outcome === "changed") {
            assert.ok(next.because.some((id) => news.includes(id)))
            for (const id of next.because) {
              assert.ok(world.fresh.has(id) ? now.includes(id) : world.lost.has(id) && !now.includes(id))
            }
          }
          if (next.outcome === "first") assert.equal(current, undefined)
      }
    }
  }
  assert.equal(checked, 64 * 9 * 8 * 8 * 8)
})

test("a diff rebuilds both texts", () => {
  const words = (kind: string, a: string, b: string) =>
    diff(a, b).filter(([k]) => k === "same" || k === kind).map(([, text]) => text).join("").replace(/\s+/gu, " ").trim()
  for (const [a, b] of [["It is 5 now", "It is 6 now"], ["", "new text"], ["old text", ""], ["a b c", "c b a"], ["same", "same"]] as const) {
    assert.equal(words("removed", a, b), a)
    assert.equal(words("added", a, b), b)
  }
  assert.deepEqual(diff("It is 5 now", "It is 6 now").map(([kind]) => kind), ["same", "removed", "added", "same"])
})
