import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, test } from "vitest"
import { HOST_DIAGNOSTIC_MARKER, type HostDiagnosticFields, makeHostDiagnostics } from "../src/HostDiagnostics.ts"

interface Observation {
  readonly event: string
  readonly outcome: HostDiagnosticFields
  readonly exceptional: boolean
}

const outcomes = [
  { outcome: { status: 200 }, exceptional: false },
  { outcome: { status: 299 }, exceptional: false },
  { outcome: { status: 300 }, exceptional: true },
  { outcome: { status: 0 }, exceptional: true },
  { outcome: { status: 200, failed: true }, exceptional: true },
  { outcome: { status: 200, timedOut: true }, exceptional: true }
] as const
const observations: ReadonlyArray<Observation> = ["chat_callback", "model_stream"].flatMap((event) =>
  outcomes.map((outcome) => ({ event, ...outcome }))
)
const pairs = observations.flatMap((first) => observations.map((second) => [first, second] as const))
const orders = [[0, 1], [1, 0]] as const
// At most five records (one instant and two begin/end pairs), plus one
// larger budget so even the longest transcript can be observed uncapped.
const budgets = [0, 1].flatMap((detailLimit) =>
  Array.from({ length: 7 }, (_, limit) => ({ detailLimit, limit }))
)
const envelope = { diagnostic: HOST_DIAGNOSTIC_MARKER, turnId: "turn" }

interface Scenario {
  readonly pair: readonly [Observation, Observation]
  readonly order: typeof orders[number]
  readonly detailLimit: number
  readonly limit: number
}

// Construct the entire uncapped transcript first. Detail belongs to the first
// opening of each event, regardless of which operation finishes first.
const transcript = ({ pair, order, detailLimit, limit }: Scenario) => {
  const detailed = (i: number) => detailLimit === 1 && (i === 0 || pair[0].event !== pair[1].event)
  const records: Array<HostDiagnosticFields> = [
    { ...envelope, event: "model_stream", phase: "first_event", atMillis: 0 }
  ]
  for (const [batch, { event }] of pair.entries()) {
    if (detailed(batch)) records.push({ ...envelope, event, phase: "begin", batch, atMillis: batch + 1 })
  }
  for (const [position, batch] of order.entries()) {
    const { event, outcome, exceptional } = pair[batch]
    const atMillis = position + 4
    const elapsedMillis = atMillis - (batch + 1)
    if (detailed(batch) || exceptional || elapsedMillis >= 4) {
      records.push({ ...envelope, event, phase: "end", batch, atMillis, elapsedMillis, ...outcome })
    }
  }
  if (limit === 0) return []
  if (records.length < limit) return records
  return [...records.slice(0, limit - 1), { ...envelope, event: "diagnostics", phase: "capped" }]
}

const observe = async ({ pair, order, detailLimit, limit }: Scenario) => {
  const lines: Array<unknown> = []
  let now = 0
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const recorder = yield* makeHostDiagnostics({
      write: (line) => lines.push(JSON.parse(line)),
      clock: () => now,
      turnId: "turn",
      slowMillis: 4,
      detailLimit,
      limit
    })
    recorder.record("model_stream", "first_event")
    now = 1
    const first = yield* recorder.begin(pair[0].event, { batch: 0 })
    now = 2
    const second = yield* recorder.begin(pair[1].event, { batch: 1 })
    const finish = [first, second] as const
    now = 4
    for (const i of order) {
      finish[i](pair[i].outcome)
      now++
      finish[i]({ status: 500 }) // A late finalizer must not change the transcript.
    }
  })))
  return lines
}

test("overlapping observations share the output cap but spend detail per event in opening order", async () => {
  let checked = 0
  for (const pair of pairs) {
    for (const order of orders) {
      for (const budget of budgets) {
        const scenario = { pair, order, ...budget }
        expect(await observe(scenario), JSON.stringify(scenario)).toStrictEqual(transcript(scenario))
        checked++
      }
    }
  }
  expect(checked).toBe(4_032)
})

test("a quiet observation reports pending on its own schedule until it settles", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const lines: Array<{ batch: number; phase: string; atMillis: number; pendingMillis?: number }> = []
      const recorder = yield* makeHostDiagnostics({
        write: (line) => lines.push(JSON.parse(line)),
        detailLimit: 1,
        pendingMillis: 100
      })
      const first = yield* recorder.begin("chat_callback", { batch: 1 })
      yield* TestClock.adjust(50)
      const second = yield* recorder.begin("chat_callback", { batch: 2 })
      yield* TestClock.adjust(100)
      second({ status: 200 })
      yield* TestClock.adjust(100)
      first({ status: 200 })
      yield* TestClock.adjust(200)
      expect(lines.map(({ batch, phase, atMillis, pendingMillis }) => [batch, phase, atMillis, pendingMillis]))
        .toEqual([
          [1, "begin", 0, undefined],
          [1, "pending", 100, 100],
          [2, "pending", 150, 100],
          [1, "pending", 200, 200],
          [1, "end", 250, undefined]
        ])
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  ))
