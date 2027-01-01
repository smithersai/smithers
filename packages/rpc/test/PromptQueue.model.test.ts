import { expect, test } from "vitest"
import { enqueue, inScope, next, type Prompt, remove, restoreDraft } from "../src/PromptQueue.ts"

test("every bounded prompt queue transition agrees with an insertion-ordered map", () => {
  const ids = ["a", "b", "c"]
  const scopes = ["chat", "terminal"]
  let states = 0

  // Each ordered sequence of distinct IDs and assigned scopes is reachable by admission alone.
  const visit = (model: ReadonlyMap<string, Prompt>): void => {
    states++
    const queue = Object.freeze(Array.from(model.values()))
    for (const scope of scopes) {
      const expected: Array<Prompt> = []
      for (const item of model.values()) {
        if (item.scope === scope) expected.push(item)
      }
      expect(inScope(queue, scope)).toEqual(expected)
      expect(next(queue, scope)).toBe(expected[0])
      const prefix = expected.reduce((text, item) => text + item.text + "\n\n", "")
      expect(restoreDraft(expected, "draft")).toBe(prefix + "draft")
      expect(restoreDraft(expected, "")).toBe(prefix.slice(0, -2))
    }

    for (const id of ids) {
      const remaining = new Map(model)
      remaining.delete(id)
      expect(remove(queue, id)).toEqual(Array.from(remaining.values()))

      for (const scope of scopes) {
        expect(enqueue(queue, { id, scope, text: " \t\n" })).toBe(queue)
        const text = id === "c" ? "other" : "same"
        const admitted = enqueue(queue, { id, scope, text: `  ${text}\n` })
        if (model.has(id)) {
          expect(admitted).toBe(queue)
        } else {
          const updated = new Map(model).set(id, Object.freeze({ id, scope, text }))
          expect(admitted).toEqual(Array.from(updated.values()))
          visit(updated)
        }
      }
    }
  }

  visit(new Map())
  expect(states).toBe(1 + 6 + 24 + 48)
})
