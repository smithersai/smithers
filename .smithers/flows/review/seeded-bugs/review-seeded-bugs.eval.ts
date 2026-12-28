/** Offline seeded-review fixture suite for the fixed-suite CLI. */
import { CaseExecutor, EvalError, Suite } from "@smthrs/evals"
import { Effect } from "effect"
import { layerMemory } from "./host.ts"
import * as Binding from "@smthrs/scorers/Binding"
import * as Scorer from "@smthrs/scorers/Scorer"
import { answerReview } from "./deterministicReviewer.ts"
import { loadCorpus } from "./labels.ts"
import { runFixture } from "./run.ts"
import { scoreCorpus, type ReviewFinding } from "./score.ts"
import { scriptedSeats } from "./scriptedSeats.ts"

const target = { name: "evals/review-seeded-bugs/fixture" }
const labels = loadCorpus()
const scorer = Scorer.make({
  id: "evals/review-seeded-bugs/f1",
  version: "1",
  name: "review-seeded-bugs/f1",
  score: ({ output, groundTruth }) => Effect.sync(() =>
    ({ score: scoreCorpus([groundTruth as (typeof labels)[number]], {
      [(groundTruth as (typeof labels)[number]).fixture]: output as ReviewFinding[]
    }).f1 })
  )
})

export const suite = Suite.make({
  name: "review-seeded-bugs",
  concurrency: 1,
  cases: labels.map((label) => ({
    name: label.fixture,
    input: label.fixture,
    expected: label
  })),
  bindings: [Binding.make({ scorer, appliesTo: target })]
})

/**
 * Builds the executor over a review host.
 *
 * Only a review that covered every changed file has findings to score. A file
 * whose review failed or was cut short has no comments, which is also what a
 * finished clean review looks like: scored, a clean control would earn the
 * perfect score, a planted bug in the lost file would read as a miss, and the
 * lost execution would never show. Such a case fails with an `executor` error
 * instead, so the run records it as a failure.
 */
export const makeExecutor = (layer: ReturnType<typeof layerMemory>): CaseExecutor.Service =>
  CaseExecutor.make((entry) =>
    Effect.gen(function*() {
      const label = labels.find((item) => item.fixture === entry.input)
      if (label === undefined) return yield* Effect.die(new Error(`Unknown fixture: ${entry.input}`))
      const review = yield* runFixture(label, layer)
      if (review.unreviewed.length > 0) {
        return yield* Effect.fail(
          new EvalError.EvalError({
            code: "executor",
            message:
              `Review of fixture '${label.fixture}' ended ${review.status} without covering every changed file, ` +
              `so its findings are not scored: ${review.unreviewed.join("; ")}`
          })
        )
      }
      return {
        output: review.findings,
        stepKey: `review-seeded-bugs/${label.fixture}`,
        latencyMs: review.latencyMs,
        target
      }
    })
  )

/** The offline executor: the deterministic reviewer over the in-memory host. */
export const executor: CaseExecutor.Service = makeExecutor(layerMemory(scriptedSeats(answerReview)))

export default { suite, executor }
