/**
 * Fit comparable Blood classifiers on one fixed training and holdout split.
 * @since 1.0.0
 */

import * as Schema from "effect/Schema"

const staticWidth = 9
const fullWidth = 18
const feature = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
const row = Schema.Array(feature).check(Schema.makeFilter((x) => x.length === fullWidth))
const examples = Schema.NonEmptyArray(Schema.Struct({ x: row, y: Schema.Literals([0, 1]) }))
const isDataset = Schema.is(Schema.Struct({
  schema: Schema.Literal("smithers.blood.dataset.v1"),
  objective: Schema.NonEmptyString,
  train: examples,
  test: examples
}))
const isModel = Schema.is(Schema.Struct({
  schema: Schema.Literal("smithers.blood.model.v1"),
  objective: Schema.NonEmptyString,
  weights: Schema.Array(Schema.Finite).check(
    Schema.makeFilter((w) => w.length === staticWidth + 1 || w.length === fullWidth + 1)
  ),
  rows: Schema.Array(row)
}))

// Index zero is the intercept. A shorter vector ignores the trace columns.
const probability = (weights: ReadonlyArray<number>, x: ReadonlyArray<number>) => {
  let z = weights[0]!
  for (let j = 1; j < weights.length; j++) z += weights[j]! * x[j - 1]!
  return 1 / (1 + Math.exp(-z))
}

const fit = (width: number, intercept: number, train: typeof examples.Type, test: typeof examples.Type) => {
  const weights = new Array<number>(width + 1).fill(0)
  const gradient = new Array<number>(width + 1)
  weights[0] = intercept
  // Preserve row order and update only after the full batch, matching the native trainer.
  for (let epoch = 0; epoch < 300; epoch++) {
    gradient.fill(0)
    for (const { x, y } of train) {
      const error = probability(weights, x) - y
      gradient[0]! += error
      for (let j = 1; j <= width; j++) gradient[j]! += error * x[j - 1]!
    }
    weights[0] -= 0.8 * (gradient[0]! / train.length)
    for (let j = 1; j <= width; j++) {
      weights[j]! -= 0.8 * (gradient[j]! / train.length + 0.001 * weights[j]!)
    }
  }

  let brier = 0
  let logLoss = 0
  const probabilities = test.map(({ x, y }) => {
    const p = probability(weights, x)
    brier += (p - y) ** 2
    const clipped = Math.max(1e-12, Math.min(1 - 1e-12, p))
    logLoss -= Math.log(y === 1 ? clipped : 1 - clipped)
    return p
  })
  return { weights, probabilities, brier: brier / test.length, logLoss: logLoss / test.length }
}

/**
 * Fit static and trace-augmented logistic models and evaluate both on the supplied holdout.
 * @category training
 * @since 1.0.0
 */
export const fitBlood = (input: unknown) => {
  if (!isDataset(input)) {
    throw new Error("Expected a smithers.blood.dataset.v1 dataset with nonempty train and test sets.")
  }
  const { objective, train, test } = input
  const positives = train.reduce((count, sample) => count + sample.y, 0)
  if (positives === 0 || positives === train.length) throw new Error("Blood training requires both outcome classes.")
  const intercept = Math.log(positives / (train.length - positives))
  return {
    schema: "smithers.blood.fit.v1" as const,
    objective,
    staticOnly: fit(staticWidth, intercept, train, test),
    withTraces: fit(fullWidth, intercept, train, test)
  }
}

/**
 * Score 18-feature rows in input order with either set of fitted Blood weights.
 * @category inference
 * @since 1.0.0
 */
export const inferBlood = (input: unknown) => {
  if (!isModel(input)) throw new Error("Expected a smithers.blood.model.v1 model with 10 or 19 finite weights.")
  return { objective: input.objective, probabilities: input.rows.map((x) => probability(input.weights, x)) }
}
