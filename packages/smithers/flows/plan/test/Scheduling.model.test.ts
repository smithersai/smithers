import { expect, it } from "vitest"
import * as Scheduling from "../src/Scheduling.ts"

const jobs = (["agent", "step"] as const).flatMap((kind) =>
  [0, 1].flatMap((priority) => [0, 1].map((arrival) => ({ kind, priority, arrival })))
)
type Job = typeof jobs[number] & { id: string }
type Ready = Scheduling.Candidate<Job>

const agents = (batch: ReadonlyArray<Ready>) => batch.filter(({ node }) => node.kind === "agent").length

// At pass t the score is priority + t - arrival. Drop the common t and rank once.
// The best feasible subset has the largest binary mask with the best job as its high bit.
const bestBatch = (ranked: ReadonlyArray<Ready>, limits: Scheduling.Usage) => {
  for (let mask = 2 ** ranked.length - 1; mask >= 0; mask--) {
    const batch = ranked.filter((_, i) => (mask & (1 << (ranked.length - 1 - i))) !== 0)
    if (batch.length <= limits.steps && agents(batch) <= limits.agents) return batch
  }
  throw new Error("The empty batch is always feasible")
}

const checkTrace = (plan: ReadonlyArray<typeof jobs[number]>, limits: Scheduling.Usage) => {
  const policy = Scheduling.make(limits)
  const initial = plan.map((job, order) =>
    Object.freeze({ node: Object.freeze({ ...job, id: String(order) }), order, waited: 0 })
  )
  const score = ({ node }: Ready) => node.priority - node.arrival
  let pending: ReadonlyArray<Ready> = [...initial].sort((a, b) => score(b) - score(a) || a.order - b.order)
  let carry: ReadonlyArray<Ready> = []

  // Each batch completes before the next pass. Even if all jobs arrive at pass 1,
  // at least one must finish per pass thereafter, so three jobs drain by pass 3.
  for (let pass = 0; pass <= plan.length; pass++) {
    const arrivals = initial.filter(({ node }) => node.arrival === pass)
    const result = policy.admit([...carry, ...arrivals].reverse(), { steps: 0, agents: 0 })
    const ready = pending.filter(({ node }) => node.arrival <= pass)
    const batch = bestBatch(ready, limits)
    const deferred = ready.filter((job) => !batch.includes(job))
    const at = (time: number) => (job: Ready) => ({ ...job, waited: time - job.node.arrival })
    expect(result, JSON.stringify({ plan, limits, pass })).toEqual({
      admitted: batch.map(at(pass)),
      deferred: deferred.map(at(pass + 1)),
      agents: agents(batch)
    })
    carry = result.deferred
    pending = pending.filter((job) => !batch.includes(job))
  }
  expect(carry).toEqual([])
}

it("matches optimal feasible batches and exact waiting times across bounded three-job traces", () => {
  for (const limits of [{ steps: 1, agents: 1 }, { steps: 2, agents: 1 }, { steps: 2, agents: 2 }]) {
    for (const a of jobs) {
      for (const b of jobs) {
        for (const c of jobs) checkTrace([a, b, c], limits)
      }
    }
  }
})
