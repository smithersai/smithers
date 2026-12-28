import { describe, expect, it } from "vitest"
import * as Tape from "../src/internal/fuzz/tape.ts"

const kinds = ["word", "double", "clone", "copy", "materialize"] as const
type Operation = readonly [(typeof kinds)[number], number, number]

describe("tape replay properties", () => {
  it.each([0, 1, 42, 0x7fffffff, 0xffffffff])("models interleaved cursors and replays seed %i", (seed) => {
    const rng = Tape.makeRng(seed)
    const inputs = [0, 1].map((bank) => ({
      key: rng.next(),
      words: Object.freeze(
        [0, 0xffffffff, 0x80000000, ...Array.from({ length: 5 }, rng.next)]
          .slice(0, bank === 0 ? 0 : 3 + rng.below(6))
      )
    }))
    const operations: Array<Operation> = [
      ["word", 0, 0],
      ["double", 1, 0],
      ["clone", 0, 0],
      // Import a later cursor across tapes, then rewind the other tape.
      ["copy", 2, 1],
      ["word", 2, 0],
      ["copy", 1, 0],
      ["materialize", 0, 17],
      ...Array.from({ length: 128 }, (): Operation => [
        kinds[rng.below(kinds.length)]!,
        rng.next(),
        rng.next()
      ])
    ]
    const limit = operations.length * 2 + 1
    const expected = inputs.map(({ words, key }) => Tape.materialize(words, key, limit))
    for (const [index, { words }] of inputs.entries()) {
      expect(expected[index]).toHaveLength(limit)
      expect(expected[index]!.slice(0, words.length)).toEqual(words)
    }

    const run = (prefixes: ReadonlyArray<ReadonlyArray<number>>) => {
      const used = inputs.map(() => ({ max: 0 }))
      const randoms = inputs.map(({ key }, index) => Tape.makeTapeRandom(prefixes[index]!, key, used[index]!, 0))
      const cursors = [0, 0]
      const owners = [0, 1]
      const highs = [0, 0]
      const output: Array<number> = []
      for (const [kind, target, other] of operations) {
        const at = target % randoms.length
        const source = other % randoms.length
        const bank = owners[at]!
        const random = randoms[at]!
        if (kind === "word" || kind === "double") {
          const start = cursors[at]!
          const value = kind === "word" ? random.nextUint32() : random.nextDoubleUnsafe()
          if (kind === "word") expect(value).toBe(expected[bank]![start])
          else {
            expect(value).toBeGreaterThanOrEqual(0)
            expect(value).toBeLessThan(1)
          }
          cursors[at] = start + (kind === "word" ? 1 : 2)
          highs[bank] = Math.max(highs[bank]!, cursors[at]!)
          output.push(value)
        } else if (kind === "clone") {
          randoms.push(random.clone())
          cursors.push(cursors[at]!)
          owners.push(bank)
        } else if (kind === "copy") {
          random.copyFrom(randoms[source]!)
          cursors[at] = cursors[source]!
        } else {
          const length = other % limit
          const words = Tape.materialize(prefixes[bank]!, inputs[bank]!.key, length)
          expect(words).toHaveLength(length)
          expect(Tape.decodeWords(Tape.encodeWords(words))).toEqual(expected[bank]!.slice(0, length))
        }
        expect(randoms.map((cursor) => cursor.snapshot())).toEqual(cursors.map((cursor) => [cursor, 0, 0, 0]))
        expect(used.map(({ max }) => max)).toEqual(highs)
      }
      return { output, cursors, owners, highs }
    }

    const first = run(inputs.map(({ words }) => words))
    const restored = inputs.map(({ words, key }, bank) =>
      Tape.decodeWords(Tape.encodeWords(
        Tape.materialize(words, key, Math.max(words.length, first.highs[bank]!))
      ))
    )
    expect(run(restored)).toEqual(first)
  })
})
