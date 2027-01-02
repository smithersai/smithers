import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { resolveBanks } from "../src/internal/ResolveNamespace.ts"
import * as Namespace from "../src/Namespace.ts"

// Give each spelling its meaning explicitly, without parsing prefixes in the model.
const spellings = [
  { bank: "x", namespace: { kind: "flow", id: "x" } },
  { bank: "flow-x", namespace: { kind: "flow", id: "x" } },
  { bank: "agent-x", namespace: { kind: "agent", id: "x" } },
  { bank: "global-x", namespace: { kind: "global", id: "x" } },
  { bank: "user-x", namespace: { kind: "user", id: "x" } },
  { bank: "flow-user-x", namespace: { kind: "flow", id: "user-x" } },
  { bank: "agent-", namespace: { kind: "flow", id: "agent-" } },
  { bank: "flow-agent-", namespace: { kind: "flow", id: "agent-" } }
] as const

type Request = ReadonlyArray<(typeof spellings)[number]>

function* requests(prefix: Request = []): Generator<Request> {
  yield prefix
  if (prefix.length < 4) {
    for (const entry of spellings) yield* requests([...prefix, entry])
  }
}

describe("recall bank resolution", () => {
  it("keeps the first position and spelling of each namespace in all lists of up to four banks", async () => {
    let count = 0
    for (const request of requests()) {
      const banks = request.map(({ bank }) => bank)
      const expected = request.filter(({ namespace }, index) =>
        !request.slice(0, index).some(({ namespace: earlier }) =>
          earlier.kind === namespace.kind && earlier.id === namespace.id
        )
      )
      expect(await Effect.runPromise(resolveBanks(banks)), JSON.stringify(banks)).toStrictEqual(expected)
      count++
    }
    expect(count).toBe(4681)
  })

  it("rejects the whole list for an invalid name in any position among aliases", async () => {
    const banks = [...spellings, ...spellings].map(({ bank }) => bank)
    for (const invalid of ["", "user-x\u0000y"]) {
      for (let index = 0; index < banks.length; index++) {
        const input = banks.map((bank, position) => position === index ? invalid : bank)
        const result = await Effect.runPromise(Effect.result(resolveBanks(input)))
        expect(result, JSON.stringify(input)).toMatchObject({
          _tag: "Failure",
          failure: { code: "invalid_namespace" }
        })
      }
    }
  })
})

const decode = Schema.decodeUnknownSync(Namespace.TagGroup)

describe("tag group evaluation", () => {
  it("agrees with set algebra for every pair of tag subsets and every match mode", () => {
    const vocabulary = ["branch:main", "stream:ci", "scope:source:run", "source:run"] as const
    const sourceBit = 0b1000
    const subsets = Array.from({ length: 16 }, (_, mask) => vocabulary.filter((_, i) => (mask & (1 << i)) !== 0))
    const modes = [undefined, "any", "all", "any_strict", "all_strict", "exact"] as const
    for (const [wanted, tags] of subsets.entries()) {
      for (const [present, subset] of subsets.entries()) {
        const record = [...subset].reverse()
        const overlap = wanted & present
        const wildcard = present === 0 && (wanted & sourceBit) === 0
        const expected = {
          any: wildcard || overlap !== 0,
          all: wildcard || overlap === wanted,
          any_strict: overlap !== 0,
          all_strict: present !== 0 && overlap === wanted,
          exact: present === wanted
        }
        for (const match of modes) {
          const group = decode(match === undefined ? { tags } : { tags, match })
          const actual = Namespace.matches(group, record)
          expect(actual, JSON.stringify({ group, record })).toBe(expected[match ?? "any"])
        }
      }
    }
  })

  it("matches the truth table for every expression over two predicates up to depth three and arity two", () => {
    // Bit i is the answer for records[i]. Build whole truth tables by bitwise
    // composition, independently of the evaluator's stack of individual answers.
    const records = [[], ["branch:main"], ["source:run"], ["branch:main", "source:run"]]
    type Expression = {
      group: Namespace.TagGroup
      truth: number
    }
    const atoms: Array<Expression> = [
      { group: { tags: ["branch:main"], match: "any_strict" }, truth: 0b1010 },
      { group: { tags: ["source:run"] }, truth: 0b1100 },
      { group: { and: [] }, truth: 0b1111 },
      { group: { or: [] }, truth: 0 }
    ]
    let expressions = atoms
    for (let depth = 2; depth <= 3; depth++) {
      const next = [...atoms]
      for (const left of expressions) {
        next.push({ group: { not: left.group }, truth: left.truth ^ 0b1111 })
        next.push({ group: { and: [left.group] }, truth: left.truth })
        next.push({ group: { or: [left.group] }, truth: left.truth })
        for (const right of expressions) {
          next.push({ group: { and: [left.group, right.group] }, truth: left.truth & right.truth })
          next.push({ group: { or: [left.group, right.group] }, truth: left.truth | right.truth })
        }
      }
      expressions = next
    }
    expect(expressions).toHaveLength(4756)
    for (const { group, truth } of expressions) {
      const decoded = decode(group)
      const actual = records.reduce(
        (mask, record, index) => Namespace.matches(decoded, record) ? mask | (1 << index) : mask,
        0
      )
      expect(actual, JSON.stringify(group)).toBe(truth)
    }
  })

  it("refuses a duplicate or seventeenth tag even when negation would turn a non-match into a match", () => {
    const tags = Array.from({ length: 16 }, (_, index) => `scope:${index}` as const)
    const negate = (tags: Namespace.Tags): Namespace.TagGroup => ({ not: { tags, match: "exact" } })
    const valid = decode(negate(tags))
    expect(Namespace.matches(valid, tags)).toBe(false)
    expect(Namespace.matches(valid, [])).toBe(true)
    for (const invalid of [negate([...tags.slice(1), "scope:1"]), negate([...tags, "scope:16"])]) {
      expect(() => decode(invalid)).toThrow()
      expect(Namespace.matches(invalid, [])).toBe(false)
    }
  })

  it("validates the entire tree even after a true disjunct at the combined depth and node limits", () => {
    // The root and its unary branch account for exactly depth nodes. The
    // remaining children are one true empty conjunction and false empty disjunctions.
    const tree = (depth: number, nodes: number): Namespace.TagGroup => {
      let branch: Namespace.TagGroup = { tags: ["source:run"] }
      for (let level = 2; level < depth; level++) branch = { and: [branch] }
      const rest = Array.from({ length: nodes - depth - 1 }, () => ({ or: [] }))
      return { or: [{ and: [] }, branch, ...rest] }
    }
    const atLimit = tree(8, 64)
    expect(Namespace.matches(decode(atLimit), [])).toBe(true)
    for (const overLimit of [tree(9, 64), tree(8, 65)]) {
      expect(() => decode(overLimit)).toThrow(/invalid_tag/u)
      expect(Namespace.matches(overLimit, [])).toBe(false)
    }
  })
})
