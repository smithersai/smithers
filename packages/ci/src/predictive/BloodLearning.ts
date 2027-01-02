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
  rankGroups: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyArray(Schema.Int.check(Schema.isGreaterThan(0))))),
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

// One unit of loss per mixed commit, split evenly across its fail/pass
// pairs. Compute the score gradient first to avoid materializing pair vectors.
const rank = (
  rows: typeof examples.Type,
  sizes: ReadonlyArray<number>,
  width: number,
  intercept: number
) => {
  const groups: Array<{ fail: Array<number>; pass: Array<number> }> = []
  let offset = 0
  for (const n of sizes) {
    if (n > rows.length - offset) throw new Error("Blood ranking group exceeds the training set.")
    const fail: Array<number> = []
    const pass: Array<number> = []
    for (let i = 0; i < n; i++, offset++) (rows[offset]!.y ? fail : pass).push(offset)
    if (fail.length && pass.length) groups.push({ fail, pass })
  }
  if (offset !== rows.length || groups.length === 0) {
    throw new Error("Blood ranking needs a complete partition and a commit with both outcomes.")
  }
  const weights = new Array<number>(width + 1).fill(0)
  const gradient = new Array<number>(width + 1)
  const residuals = new Array<number>(rows.length)
  const scores = () =>
    rows.map(({ x }) => {
      let z = 0
      for (let j = 1; j <= width; j++) z += weights[j]! * x[j - 1]!
      return z
    })
  for (let epoch = 0; epoch < 80; epoch++) {
    const values = scores()
    residuals.fill(0)
    for (const { fail, pass } of groups) {
      const mass = 1 / (groups.length * fail.length * pass.length)
      for (const a of fail) {
        for (const b of pass) {
          const error = mass / (1 + Math.exp(values[a]! - values[b]!))
          residuals[a]! -= error
          residuals[b]! += error
        }
      }
    }
    gradient.fill(0)
    for (let i = 0; i < rows.length; i++) {
      for (let j = 1; j <= width; j++) gradient[j]! += residuals[i]! * rows[i]!.x[j - 1]!
    }
    for (let j = 1; j <= width; j++) weights[j]! -= 0.5 * (gradient[j]! + 0.1 * weights[j]!)
  }

  // Calibrate the direction on training outcomes only. Centering makes a
  // constant feature cancel. Fold the affine transform into portable weights.
  const initial = intercept
  const values = scores()
  const mean = values.reduce((a, b) => a + b, 0) / rows.length
  let slope = 1
  for (let epoch = 0; epoch < 300; epoch++) {
    let bias = 0
    let scale = 0
    for (let i = 0; i < rows.length; i++) {
      const centered = values[i]! - mean
      const error = 1 / (1 + Math.exp(-(intercept + slope * centered))) - rows[i]!.y
      bias += error
      scale += error * centered
    }
    intercept -= 0.8 * bias / rows.length
    slope = Math.max(0, slope - 0.8 * (scale / rows.length + 0.001 * slope))
  }
  // Pooled outcomes can oppose every within-commit comparison. If the
  // constrained fit collapses, keep the original direction at the base rate.
  if (slope === 0) {
    slope = 1
    intercept = initial
  }
  weights[0] = intercept - slope * mean
  for (let j = 1; j <= width; j++) weights[j]! *= slope
  return weights
}

const pointwise = (width: number, intercept: number, train: typeof examples.Type) => {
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

  return weights
}

const fit = (
  width: number,
  intercept: number,
  train: typeof examples.Type,
  test: typeof examples.Type,
  groups?: ReadonlyArray<number>
) => {
  const weights = groups ? rank(train, groups, width, intercept) : pointwise(width, intercept, train)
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
  const { objective, train, test, rankGroups } = input
  const positives = train.reduce((count, sample) => count + sample.y, 0)
  if (positives === 0 || positives === train.length) throw new Error("Blood training requires both outcome classes.")
  const intercept = Math.log(positives / (train.length - positives))
  return {
    schema: "smithers.blood.fit.v1" as const,
    objective,
    staticOnly: fit(staticWidth, intercept, train, test, rankGroups ?? undefined),
    withTraces: fit(fullWidth, intercept, train, test, rankGroups ?? undefined)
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
