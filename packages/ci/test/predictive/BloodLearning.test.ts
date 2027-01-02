import { Readable } from "node:stream"
import { describe, expect, it, vi } from "vitest"
import { fitBlood, inferBlood, predict } from "../../src/predictive/index.ts"

const features = (first = 0, lastStatic = 0, firstTrace = 0, lastTrace = 0) => {
  const x = new Array<number>(18).fill(0)
  x[0] = first
  x[8] = lastStatic
  x[9] = firstTrace
  x[17] = lastTrace
  return x
}

const dataset = {
  schema: "smithers.blood.dataset.v1",
  objective: "failure",
  train: [
    { x: features(), y: 0 },
    { x: features(1, 0.5, 0.75, 1), y: 1 },
    { x: features(0.25, 1, 0.1, 0.5), y: 0 }
  ],
  test: [{ x: features(0.9, 0.2, 0.98, 0.9), y: 1 }, { x: features(0.1, 0.8, 0.01, 0.02), y: 0 }]
}
const model = {
  schema: "smithers.blood.model.v1",
  objective: dataset.objective,
  weights: new Array<number>(10).fill(0),
  rows: dataset.test.map(({ x }) => x)
}

describe("Blood learning", () => {
  it("compares only within revisions, weights commits equally and reloads the calibrated direction", () => {
    const failA = { x: features(1, 0, 1, 0), y: 1 }
    const passA = { x: features(0, 0, 1, 1), y: 0 }
    const failB = { x: features(0, 1, 0, 1), y: 1 }
    const passB = { x: features(), y: 0 }
    const sample = {
      ...dataset,
      train: [failA, passA, passA, failB, passB, { x: features(0, 0, 1), y: 0 }],
      rankGroups: [3, 2, 1],
      test: [failA, passA]
    }
    const { staticOnly, withTraces } = fitBlood(sample)
    // Two opposing differences in the last trace feature cancel despite the duplicate pass.
    expect(withTraces.weights.slice(10)).toEqual(Array(9).fill(0))
    expect(withTraces.weights[1]).toBeCloseTo(7.824474952297441, 12)
    expect(withTraces.weights[9]).toEqual(withTraces.weights[1])
    expect(staticOnly.weights).toEqual(withTraces.weights.slice(0, 10))
    expect(withTraces.probabilities[0]).toBeCloseTo(0.9737356202098358, 12)
    expect(withTraces.probabilities[1]).toBeCloseTo(0.014606869267008332, 12)
    expect(inferBlood({ ...model, weights: withTraces.weights, rows: [failA.x, passA.x] }).probabilities)
      .toEqual(withTraces.probabilities)
    const changed = fitBlood({ ...sample, test: [passB] })
    expect(changed.withTraces.weights).toEqual(withTraces.weights)
    expect(fitBlood({ ...sample, train: [passA, failA, passA, ...sample.train.slice(3)] })).toEqual(fitBlood(sample))
  })

  it("retains the pair order when pooled calibration would erase it", () => {
    const pair = [{ x: features(1), y: 1 }, { x: features(), y: 0 }]
    const pass = { x: features(1), y: 0 }
    const fail = { x: features(), y: 1 }
    const result = fitBlood({ ...dataset, train: [...pair, pass, pass, fail, fail], rankGroups: [2, 2, 2], test: pair })
    expect(result.staticOnly.weights[1]).toBeCloseTo(1.633455897626453, 12)
    expect(result.withTraces.probabilities).toEqual(result.staticOnly.probabilities)
    expect(result.staticOnly.probabilities[0]).toBeCloseTo(0.6935413333672169, 12)
    expect(result.staticOnly.probabilities[1]).toBeCloseTo(0.3064586666327831, 12)
  })

  it("rejects malformed partitions and requires a mixed training group", () => {
    for (const rankGroups of [[], [0, 3], [-1, 4], [1.5, 1.5], [2], [4], [1, 1, 1], ["3"]]) {
      expect(() => fitBlood({ ...dataset, rankGroups })).toThrow()
    }
    const tied = { ...dataset, train: [{ x: features(), y: 0 }, { x: features(), y: 1 }], rankGroups: [2] }
    expect(fitBlood(tied).withTraces.probabilities).toEqual([0.5, 0.5])
  })

  it("fits both widths on one imbalanced training split and scores the holdout in order", () => {
    const result = fitBlood(dataset)
    expect(result.schema).toBe("smithers.blood.fit.v1")
    expect(result.objective).toBe(dataset.objective)
    const { staticOnly, withTraces } = result
    // Independent batch calculation using an explicit column of ones for the intercept.
    expect(staticOnly.weights).toHaveLength(10)
    expect(staticOnly.weights[0]).toBeCloseTo(-3.5835524550669056, 12)
    expect(staticOnly.weights[1]).toBeCloseTo(7.328316950349048, 12)
    expect(staticOnly.weights[9]).toBeCloseTo(-1.612649367607266, 12)
    expect(staticOnly.probabilities[0]).toBeCloseTo(0.9363984313888756, 12)
    expect(staticOnly.probabilities[1]).toBeCloseTo(0.015660330205342483, 12)
    expect(staticOnly.brier).toBeCloseTo(0.002145202735967965, 12)
    expect(staticOnly.logLoss).toBeCloseTo(0.040749233565991645, 12)
    expect(withTraces.weights).toHaveLength(19)
    expect(withTraces.weights[0]).toBeCloseTo(-4.255813937744385, 12)
    expect(withTraces.weights[10]).toBeCloseTo(3.2746159368835595, 12)
    expect(withTraces.weights[18]).toBeCloseTo(2.6730814870454216, 12)
    expect(withTraces.probabilities[0]).toBeCloseTo(0.9876109388013717, 12)
    expect(withTraces.probabilities[1]).toBeCloseTo(0.004118612403884469, 12)
    expect(withTraces.brier).toBeCloseTo(0.00008522590275839365, 12)
    expect(withTraces.logLoss).toBeCloseTo(0.008296781337481997, 12)
    for (const { weights, probabilities } of [staticOnly, withTraces]) {
      expect(inferBlood({ ...model, weights })).toEqual({ objective: model.objective, probabilities })
    }
  })

  it("keeps the holdout out of training and trace features out of the static fit", () => {
    const test = dataset.test.map(({ x, y }) => ({ x, y: 1 - y }))
    const original = fitBlood(dataset)
    const relabeled = fitBlood({ ...dataset, test })
    for (const variant of ["staticOnly", "withTraces"] as const) {
      expect(relabeled[variant].weights).toEqual(original[variant].weights)
      expect(relabeled[variant].probabilities).toEqual(original[variant].probabilities)
      expect(relabeled[variant].logLoss).toBeGreaterThan(original[variant].logLoss)
    }
    const train = dataset.train.map(({ x, y }) => ({ x: x.map((v, j) => j < 9 ? v : 0), y }))
    const masked = fitBlood({ ...dataset, train })
    expect(masked.staticOnly).toEqual(original.staticOnly)
    expect(masked.withTraces.probabilities).toEqual(masked.staticOnly.probabilities)
    expect(inferBlood({ ...model, rows: [] }).probabilities).toEqual([])
  })

  it("rejects malformed, one-class and unbounded training or inference data", () => {
    expect(() => fitBlood(null)).toThrow()
    for (const invalid of [{ schema: "old" }, { objective: "" }, { train: [] }, { test: [] }]) {
      expect(() => fitBlood({ ...dataset, ...invalid })).toThrow()
    }
    for (const y of [0, 1]) {
      expect(() => fitBlood({ ...dataset, train: [{ x: features(), y }] })).toThrow(/both outcome classes/)
    }
    for (const y of [false, 2, "1"]) {
      expect(() => fitBlood({ ...dataset, test: [{ x: features(), y }] })).toThrow()
    }
    for (const x of [[], features().slice(1), [...features(), 0], features(-1), features(1.01), features(NaN)]) {
      expect(() => fitBlood({ ...dataset, test: [{ x, y: 0 }] })).toThrow()
      expect(() => inferBlood({ ...model, rows: [x] })).toThrow()
    }
    for (
      const invalid of [
        { schema: "old" },
        { objective: "" },
        { rows: null },
        { weights: [0] },
        { weights: [...model.weights, 0] },
        { weights: model.weights.with(1, Infinity) }
      ]
    ) expect(() => inferBlood({ ...model, ...invalid })).toThrow()
  })
})

const run = async (command: string, input: string, ...extra: Array<string>) => {
  const saved = Object.getOwnPropertyDescriptor(process, "stdin")!
  const bytes = Buffer.from(input)
  const stdin = Readable.from([bytes.subarray(0, 15), bytes.subarray(15)])
  const out = vi.spyOn(console, "log").mockImplementation(() => {})
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  try {
    Object.defineProperty(process, "stdin", { value: stdin })
    const code = await predict(["blood", command, ...extra], process.cwd(), {})
    return { code, out: out.mock.calls.flat().join(""), error: error.mock.calls.flat().join("") }
  } finally {
    Object.defineProperty(process, "stdin", saved)
    stdin.destroy()
    out.mockRestore()
    error.mockRestore()
  }
}

describe("predict blood fit and infer", () => {
  it("reads one JSON document from stdin and writes the same values as the public API", async () => {
    const fit = await run("fit", JSON.stringify(dataset))
    expect(fit).toEqual({ code: 0, out: JSON.stringify(fitBlood(dataset)), error: "" })
    const request = { ...model, weights: JSON.parse(fit.out).withTraces.weights }
    expect(await run("infer", JSON.stringify(request))).toEqual({
      code: 0,
      out: JSON.stringify(inferBlood(request)),
      error: ""
    })
  })

  it("rejects extra arguments and bad input without printing the document", async () => {
    expect((await run("fit", "", "--json")).code).toBe(2)
    for (const input of ["private data", "{\"private\":true}"]) {
      const failure = await run("infer", input)
      expect(failure.code).toBe(4)
      expect(failure.out).toBe("")
      expect(failure.error).not.toContain("private")
    }
  })
})
