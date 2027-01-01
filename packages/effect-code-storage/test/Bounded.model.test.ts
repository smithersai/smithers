import { Effect, Stream } from "effect"
import { expect, test } from "vitest"
import { readPackets } from "../src/internal/bounded.ts"

test("packet delivery and truncation are independent of every chunk boundary", () => {
  const bytes = new TextEncoder().encode("0005.0000")
  bytes[4] = 0xff
  // The payload completes at byte 5 and the flush at byte 9, regardless of chunking.
  const packets = [Uint8Array.of(0xff), null]

  // Each bit selects one of the eight gaps between adjacent bytes.
  for (let cuts = 0; cuts < 2 ** (bytes.length - 1); cuts++) {
    const chunks: Array<Uint8Array> = []
    let start = 0
    for (let end = 1; end < bytes.length; end++) {
      if ((cuts & (1 << (end - 1))) === 0) continue
      chunks.push(bytes.subarray(start, end))
      start = end
    }
    chunks.push(bytes.subarray(start))
    const stream = Stream.fromIterable(chunks)

    for (let budget = 0; budget <= bytes.length + 1; budget++) {
      const complete = budget < 5 ? 0 : budget < 9 ? 1 : 2
      for (const stopAfter of [1, 2, Infinity]) {
        const seen: Array<Uint8Array | null> = []
        const result = Effect.runSync(readPackets(stream, budget, (payload) => {
          seen.push(payload)
          return seen.length < stopAfter
        }))
        expect({ seen, result }, `cuts=${cuts}, budget=${budget}, stopAfter=${stopAfter}`).toEqual({
          seen: packets.slice(0, Math.min(complete, stopAfter)),
          result: { invalid: false, truncated: budget <= bytes.length && complete < stopAfter }
        })
      }
    }
  }
})
