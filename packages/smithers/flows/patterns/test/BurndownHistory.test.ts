import * as Effect from "effect/Effect"
import { expect, it } from "vitest"
import * as Burndown from "../src/Burndown.ts"

// 152790efc. A completed landing is final even when both subsequent callbacks fail.
it("isolates rendering and release failures across shuffled landing queues", async () => {
  let seed = 0x152790ef
  for (let trial = 0; trial < 32; trial++) {
    const ids = ["bad", "skip", ...Array.from({ length: trial % 8 }, (_, i) => String(i))]
    for (let i = ids.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const j = seed % (i + 1)
      const saved = ids[i]!
      ids[i] = ids[j]!
      ids[j] = saved
    }
    const calls: Array<string> = []
    const released = new Map<string, { status: Burndown.Status; detail: string }>()
    const note = (entry: string) => Effect.sync(() => void calls.push(entry))
    const result = await Effect.runPromise(Burndown.round({
      input: undefined,
      round: trial,
      items: ids.map((id) => ({ id })),
      rows: [{ id: "bad", status: "requeued", detail: "offline", requeues: 1 }]
    }, {
      key: "history",
      concurrency: 2,
      landConcurrency: trial < 16 ? 1 : Number.MAX_SAFE_INTEGER,
      select: ({ item }) => Effect.succeed(item.id === "skip" ? Burndown.skip("excluded") : Burndown.ours),
      claim: ({ item }) => note("claim:" + item.id),
      work: ({ item }) => Effect.as(note("work:" + item.id), item.id),
      land: ({ item }) => Effect.as(note("land:" + item.id), "rev-" + item.id),
      detail: (output: string, revision: string | undefined) => {
        if (output === "bad") throw new Error("cannot render " + revision)
        return output + " at " + revision
      },
      release: ({ item, status, detail }) => {
        released.set(item.id, { status, detail })
        return Effect.andThen(
          note("release:" + item.id),
          item.id === "bad" ? Effect.fail("cleanup failed") : Effect.void
        )
      }
    }))
    const selected = ids.filter((id) => id !== "skip")
    const expected = selected.flatMap((id) => ["claim:", "work:", "land:", "release:"].map((step) => step + id))
    expect(calls.sort()).toEqual(expected.sort())
    const diagnostic = released.get("bad")!.detail
    expect(diagnostic).toContain("detail: cannot render rev-bad")
    expect(released.get("bad")!.status).toBe("landed")
    expect(result.launched).toBe(selected.length)
    expect(result.deferred).toBe(0)
    expect(result.rows).toEqual(ids.map((id) => {
      if (id === "skip") return { id, status: "skipped", detail: "excluded" }
      if (id === "bad") return { id, status: "landed", detail: diagnostic + "; release: cleanup failed", requeues: 1 }
      const row = { status: "landed", detail: id + " at rev-" + id }
      expect(released.get(id)).toEqual(row)
      return { id, ...row }
    }))
  }
})
