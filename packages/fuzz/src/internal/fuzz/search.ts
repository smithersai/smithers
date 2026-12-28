import * as Arr from "effect/Array"
import { bucket, type Measured } from "./evaluate.ts"
import type * as Format from "./format.ts"
import * as Tape from "./tape.ts"

interface Entry {
  readonly input: Format.Input
  readonly length: number
}

const boundaryWords = [0, 1, 0x7fffffff, 0x80000000, 0xffffffff]

/**
 * The kept inputs of one run and the feature map that decides which inputs to keep and which to mutate next.
 *
 * @internal
 */
export interface Search {
  /** Keeps the input when its execution was interesting, and answers whether it did. */
  readonly admit: (input: Format.Input, measured: Measured<unknown>) => boolean
  /** Chooses the input of the given execution: a fresh one, or a mutation of a kept one. */
  readonly choose: (executions: number) => Format.Input
  readonly entries: ReadonlyArray<Entry>
  readonly features: Readonly<Record<string, number>>
}

/** @internal */
export const makeSearch = (rng: Tape.Rng, maximumSize: number): Search => {
  const features: Record<string, number> = {}
  // Executions that produced each (feature, bucket) pair. An entry's energy is the rarity of the rarest pair it owns,
  // following AFL++'s "fast" power schedule, so the search keeps working on the frontier.
  const pairHits = new Map<number, number>()
  // Pairs from sources that measure progress through the program (spans, observations, injected providers). When there
  // are any, only they give energy: structural and cause pairs keep adding diverse entries, but a rarely seen size
  // bucket must not starve the entry at the frontier of the program.
  const guided = new Set<number>()
  const best = new Map<string, number>()
  const owners = new Map<number, number>()
  // The best entry for each score label. Champions get the highest energy, so a score is climbed, not just recorded.
  const champions = new Map<string, number>()
  const entries: Array<Entry> = []

  // A new (feature, count bucket) pair or a better score makes an execution interesting.
  const admit = (input: Format.Input, measured: Measured<unknown>): boolean => {
    let interesting = false
    const pairs: Array<number> = []
    for (const [id, count] of measured.hits) {
      const pair = Tape.mix32(id ^ Math.imul(bucket(count) + 1, 0x9e3779b9))
      pairs.push(pair)
      const hits = pairHits.get(pair)
      pairHits.set(pair, (hits ?? 0) + 1)
      if (hits === undefined) {
        const source = measured.sources.get(id)!
        features[source] = (features[source] ?? 0) + 1
        if (source !== "structural" && source !== "causes") guided.add(pair)
        interesting = true
      }
    }
    const index = entries.length
    for (const [label, value] of measured.scores) {
      if ((best.get(label) ?? -Infinity) < value) {
        best.set(label, value)
        champions.set(label, index)
        interesting = true
      }
    }
    if (!interesting) return false
    const length = input.words.length + input.schedule.length
    entries.push({ input, length })
    for (const pair of pairs) {
      const owner = owners.get(pair)
      if (owner === undefined || Arr.getUnsafe(entries, owner).length > length) owners.set(pair, index)
    }
    return true
  }

  const fresh = (executions: number): Format.Input => ({
    size: executions <= 32 ? Math.round((executions - 1) * maximumSize / 31) : rng.below(maximumSize + 1),
    bias: 2 + rng.below(5),
    nullPrototype: rng.below(8) === 0,
    key: rng.next(),
    words: [],
    scheduleKey: rng.next(),
    schedule: []
  })

  const mutate = (parent: Format.Input): Format.Input => {
    let { bias, key, nullPrototype, schedule, size, words } = parent
    let count = 1
    while (count < 8 && rng.below(2) === 0) count++
    for (; count > 0; count--) {
      const lane = schedule.length > 0 && rng.below(2) === 0
      const tape = Array.from(lane ? schedule : words)
      const at = rng.below(tape.length + 1)
      const length = 1 + rng.below(Math.min(16, tape.length + 1))
      const other = Arr.getUnsafe(entries, rng.below(entries.length)).input
      // The append position has no prior word. Preserve its numeric coercion in existing seeded searches.
      const word = tape[at] ?? Number.NaN
      switch (rng.below(tape.length === 0 ? 1 : 14)) {
        case 0:
          tape.splice(at, 0, ...Array.from({ length }, rng.next))
          break
        case 1:
          tape[at] = rng.next()
          break
        case 2:
          tape[at] = Arr.getUnsafe(boundaryWords, rng.below(boundaryWords.length))
          break
        case 3:
          tape[at] = (word + 1 + rng.below(16)) >>> 0
          break
        case 4:
          tape[at] = (word - 1 - rng.below(16)) >>> 0
          break
        case 5:
          tape[at] = (word ^ 1 << rng.below(32)) >>> 0
          break
        case 6:
          tape.fill(0, at, at + length)
          break
        case 7:
          tape.splice(at, length)
          break
        case 8:
          tape.splice(at, 0, ...tape.slice(at, at + length))
          break
        case 9:
          Tape.spliceTail(tape, at, (lane ? other.schedule : other.words).slice(at))
          break
        case 10:
          size = Math.min(
            maximumSize,
            Math.max(0, size + (rng.below(2) === 0 ? -1 : 1) * (1 + rng.below(1 + (size >> 1))))
          )
          break
        case 11:
          nullPrototype = !nullPrototype
          break
        case 12:
          bias = Math.min(6, Math.max(2, bias + (rng.below(2) === 0 ? -1 : 1)))
          break
        case 13:
          key = rng.next()
          break
      }
      tape.length = Math.min(tape.length, 4096)
      if (lane) schedule = tape
      else words = tape
    }
    return { size, bias, nullPrototype, key, words, scheduleKey: parent.scheduleKey, schedule }
  }

  const choose = (executions: number): Format.Input => {
    if (entries.length === 0 || executions <= 32 || rng.below(8) === 0) return fresh(executions)
    if (rng.below(4) === 0) return mutate(Arr.getUnsafe(entries, rng.below(entries.length)).input)
    const energy = new Map<number, number>()
    let total = 0
    for (const champion of champions.values()) {
      total += 1 - (energy.get(champion) ?? 0)
      energy.set(champion, 1)
    }
    const guiding = guided.size > 0
    for (const [pair, owner] of owners) {
      if (guiding && !guided.has(pair)) continue
      const rarity = 1 / pairHits.get(pair)!
      const previous = energy.get(owner) ?? 0
      if (rarity > previous) {
        energy.set(owner, rarity)
        total += rarity - previous
      }
    }
    let pick = rng.next() / 0x100000000 * total
    let chosen = 0
    for (const [owner, rarity] of energy) {
      chosen = owner
      pick -= rarity
      if (pick < 0) break
    }
    return mutate(Arr.getUnsafe(entries, chosen).input)
  }

  return { admit, choose, entries, features }
}
