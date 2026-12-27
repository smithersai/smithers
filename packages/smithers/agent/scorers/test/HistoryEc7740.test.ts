import { Effect, Result } from "effect"
import { expect, it } from "vitest"
import * as Checks from "../src/Checks.ts"
import * as Scorers from "../src/Scorers.ts"

// Actual parent replay: test/formal/replay-history.mjs <canonical-parent-directory>.
// ec7740b0f509574835c121719fd53dacb355351c, four independently failing surfaces.
it("ec7740: quoted labels with timestamps preserve one decoded file identity", async () => {
  const output = "--- \"a/caf\\303\\251\"\t2026-01-01\n+++ \"b/caf\\303\\251\"\t2026-01-01\n@@ -1 +1 @@\n-a\n+b\n"
    + "--- a/café\n+++ b/café\n@@ -1 +1 @@\n-a\n+b\n"
  const result = await Effect.runPromise(Effect.result(Scorers.touchedFiles({ max: 1 }).score({ input: null, output })))
  expect(Result.isSuccess(result)).toBe(true)
  if (Result.isSuccess(result)) expect(result.success).toMatchObject({ score: 1, meta: { files: 1 } })
})
it("ec7740: explicit typographic patterns preserve alternatives and caller state", () => {
  const pattern = /“yes”|ready/gu
  pattern.lastIndex = 7
  expect(Checks.includes("“yes” and ready", [pattern]).pass).toBe(true)
  expect(Checks.excludes("“yes”", [pattern]).pass).toBe(false)
  expect(pattern.lastIndex).toBe(7)
  expect(Checks.excludes("neither", [pattern]).pass).toBe(true)
})
it("ec7740: shorter fence runs and info text cannot close a longer fence", () => {
  expect(Checks.truncated("````ts\n```\nconst x = 1\n").pass).toBe(false)
  expect(Checks.truncated("````ts\n```\nword...\n````\nFinished.").pass).toBe(true)
  expect(Checks.truncated("```ts\n```not-a-close\n").pass).toBe(false)
  expect(Checks.truncated("```bad`info\ncut...").pass).toBe(false)
})
it("ec7740: question punctuation before typographic quotes survives URL rewriting", () => {
  expect(Checks.questions("“Ready?” ‘Really?’ [link](https://x.test/?a=b)")).toBe(2)
  expect(Checks.questions("“Ready” [why?](https://x.test/?a=b)")).toBe(1)
})
