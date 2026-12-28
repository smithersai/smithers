import { describe, expect, test } from "bun:test"
import * as Model from "@smthrs/model/Model"
import { CaseExecutor, Runner, Suite } from "@smthrs/evals"
import { Effect, Fiber, Layer, Stream } from "effect"
import { existsSync } from "node:fs"
import { answerReview } from "./deterministicReviewer.ts"
import { layerMemory } from "./host.ts"
import { executor, makeExecutor, suite } from "./review-seeded-bugs.eval.ts"
import { scriptedSeats, seatsOn } from "./scriptedSeats.ts"

const runOptions = { runId: "review-seeded-bugs-adapter", at: "2026-01-01T00:00:00.000Z" } as const

/** The declared suite narrowed to one fixture, a clean control unless named. */
async function only(fixture = "clean-refactor"): Promise<Suite.Suite> {
  const declared = await Effect.runPromise(suite)
  const control = declared.cases.find((entry) => entry.name === fixture)
  if (control === undefined) throw new Error(`the corpus has no ${fixture} fixture`)
  return Effect.runPromise(
    Suite.make({ name: declared.name, concurrency: 1, bindings: declared.bindings, cases: [control] })
  )
}

/** Runs the narrowed suite through the evals runner with the given adapter. */
function runWith(adapter: CaseExecutor.Service, narrowed: Suite.Suite): Promise<Runner.RunResult> {
  return Effect.runPromise(
    Runner.run(narrowed, runOptions).pipe(Effect.provide(Layer.succeed(CaseExecutor.CaseExecutor)(adapter)))
  )
}

describe("the fixed-suite adapter", () => {
  test("a clean control whose review failed is a lost execution, not a perfect score", async () => {
    // Every seat refuses, so every file review fails and the review ends
    // `failed` with no comments: the same comments a finished clean review has.
    const refusing = makeExecutor(layerMemory(scriptedSeats(() => undefined)))
    const result = await runWith(refusing, await only())

    expect(result.cases).toHaveLength(1)
    expect(result.cases[0].execution).toBeUndefined()
    expect(result.cases[0].error).toMatchObject({ code: "executor", path: "cases['clean-refactor']" })
    expect(result.cases[0].error?.message).toContain("ended failed")
    expect(result.observations).toEqual([])
  }, 120_000)

  test("a review that lost only the file with the bug is a lost execution, not a miss", async () => {
    const partial = makeExecutor(layerMemory(scriptedSeats((ask) =>
      ask.includes("Current file path: src/session.ts") ? undefined : answerReview(ask)
    )))
    const result = await runWith(partial, await only("cross-file-signature-mismatch"))

    expect(result.cases[0].execution).toBeUndefined()
    expect(result.cases[0].error).toMatchObject({ code: "executor" })
    expect(result.cases[0].error?.message).toContain("completed_with_warnings")
    expect(result.cases[0].error?.message).toContain("src/session.ts: ")
    expect(result.observations).toEqual([])
  }, 120_000)

  test("interrupting a case stops its review and removes its repository", async () => {
    let asked = (_repository: string) => {}
    const reviewing = new Promise<string>((resolve) => (asked = resolve))
    let stopped = false
    const silent = Model.make({
      stream: (request) =>
        Stream.suspend(() => {
          // The prompt names the repository it reviews, so the test watches that one and no other run's.
          asked(/^Repository: (.+)$/m.exec(JSON.stringify(request).replaceAll("\\n", "\n"))![1])
          return Stream.never.pipe(Stream.ensuring(Effect.sync(() => (stopped = true))))
        })
    })
    const [entry] = (await only()).cases
    const running = Effect.runFork(makeExecutor(layerMemory(seatsOn(silent))).run(entry))
    const repository = await reviewing
    expect(existsSync(repository)).toBe(true)
    await Effect.runPromise(Fiber.interrupt(running))

    expect(stopped).toBe(true)
    expect(existsSync(repository)).toBe(false)
  }, 120_000)

  test("a finished clean review scores its findings", async () => {
    const result = await runWith(executor, await only())

    expect(result.cases[0].error).toBeUndefined()
    expect(result.cases[0].execution).toMatchObject({ output: [], stepKey: "review-seeded-bugs/clean-refactor" })
    expect(result.cases[0].execution!.latencyMs).toBeGreaterThan(0)
    expect(result.observations).toHaveLength(1)
    expect(result.observations[0]).toMatchObject({ case: "clean-refactor", kind: "score", score: 1 })
  }, 120_000)
})

test("each declared case executes and scores the same fixture", async () => {
  const declared = await Effect.runPromise(suite)

  expect(declared.cases.length).toBeGreaterThan(0)
  for (const entry of declared.cases) {
    expect(entry).toMatchObject({ input: entry.name, expected: { fixture: entry.name } })
  }
})
