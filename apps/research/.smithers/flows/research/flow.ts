import { Action, Flow, FlowRuntime } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { investigate, plan, ResearchError, synthesize } from "../../../src/agents.ts"
import * as Store from "../../../src/store.ts"
import { apply, assignments, childrenOf, Lead, lenses, next, Plan, Request, type Tree } from "../../../src/tree.ts"

const version = { implementationVersion: "research/v1" }
const Job = Schema.Struct({
  run: Schema.String,
  topic: Schema.String,
  path: Schema.Array(Schema.String),
  lead: Lead,
  plan: Plan,
  maxResearchers: Schema.Int,
  known: Schema.Array(Schema.String)
})
const Receipt = Schema.Struct({
  run: Schema.String,
  round: Schema.Int,
  researchers: Schema.Int,
  failed: Schema.Int,
  added: Schema.Int
})

const Prepare = Action.make("research/Prepare", {
  ...version,
  payload: Request,
  success: Schema.NullOr(Job),
  error: ResearchError
})
const Search = Action.make("research/Search", {
  ...version,
  payload: { job: Schema.NullOr(Job), group: Schema.Int },
  success: Schema.Int,
  error: ResearchError
})
const Synthesize = Action.make("research/Synthesize", {
  ...version,
  payload: { job: Schema.NullOr(Job) },
  success: Receipt,
  error: ResearchError
})

export default Flow.make("research", {
  description: "Investigate a lead, rank the evidence and synthesize the tree.",
  capabilities: ["model:gpt-6.2-astra", "model:gpt-6-luna"],
  effects: {
    reads: ["research"],
    writes: ["research"],
    mode: "expected",
    onConflict: "serialize",
    tier: "compensable"
  },
  modelInvocable: false,
  payload: Request,
  success: Receipt,
  error: ResearchError,
  body: Node.capture(version, (input) =>
    Prepare.call(input).pipe(
      Node.bindPlanned(Node.capture({ ...version, maxResearchers: input.maxResearchers }, (job) => {
        // A bounded group ends at a durable boundary, where the Cloudflare drive can yield.
        let search = Search.call({ job, group: 0 })
        for (let group = 1; group * lenses.length < input.maxResearchers; group++) {
          search = Node.andThen(search, Search.call({ job, group }))
        }
        return Node.andThen(search, Synthesize.call({ job }))
      }))
    ))
})

const lineage = (tree: Tree, lead: Lead) => {
  const path: string[] = []
  for (let id: number | null = lead.id; id !== null; id = tree.leads[id]!.parent) {
    path.unshift(tree.leads[id]!.question)
  }
  return path
}

const stage = (name: string, researchRun?: string) => <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const { executionId: run } = yield* FlowRuntime.FlowInstance
    return yield* effect.pipe(
      Effect.mapError((error) =>
        error instanceof ResearchError ? error : new ResearchError({ stage: name + "-storage" })
      ),
      Effect.tapError((error) =>
        Effect.gen(function*() {
          yield* Effect.logError("research.failed").pipe(Effect.annotateLogs({ run, stage: error.stage }))
          yield* Store.setStage(researchRun ?? run, error.stage).pipe(Effect.ignore)
        })
      )
    )
  })

const prepare = Prepare.toLayer((input) =>
  Effect.gen(function*() {
    const { executionId: run } = yield* FlowRuntime.FlowInstance
    const tree = yield* Store.open(input)
    if (tree.leads[0]?.question !== input.topic) return yield* new ResearchError({ stage: "topic-conflict" })
    const lead = next(tree)
    if (!lead) return null
    const path = lineage(tree, lead)
    const pending = yield* Store.pending(lead.id, tree.round + 1)
    if (pending) return { ...input, ...pending, lead, path, known: [] }
    yield* Store.begin(run, lead.id, tree.round + 1)
    const history = yield* Store.memory(lead.id, run)
    const maxBriefs = Math.ceil(input.maxResearchers / lenses.length)
    const parent = lead.parent === null ? undefined : tree.leads[lead.parent]
    const context = {
      path,
      lead,
      history,
      children: childrenOf(tree, lead.id),
      maxBriefs,
      ...(parent ? { parentSummary: parent.summary, parentEvidence: (yield* Store.memory(parent.id, run)).best } : {})
    }
    const proposed = yield* plan(lead.id, context)
    let briefs = yield* Store.novel(run, proposed.briefs)
    if (briefs.length < 10) {
      const reserve = yield* plan(lead.id, {
        ...context,
        replaceRepeated: proposed.briefs,
        instruction: "Previous questions overlap prior research. Propose ten entirely different questions."
      })
      briefs = yield* Store.novel(run, [...briefs, ...reserve.briefs])
      if (briefs.length < 10) return yield* new ResearchError({ stage: "plan-repeated" })
    }
    const selected = { briefs: briefs.slice(0, maxBriefs) }
    const count = assignments(selected, input.maxResearchers).length
    yield* Store.remember(run, lead.id, selected.briefs, count)
    const known = [...history.best, ...history.recent, ...history.project, ...context.parentEvidence ?? []]
      .map(({ claim }) => String(claim))
    return { ...input, lead, path, plan: selected, run, known: [...new Set(known)] }
  }).pipe(stage("prepare")), version)

const search = Search.toLayer(({ job, group }) =>
  Effect.gen(function*() {
    if (!job || job.run !== (yield* FlowRuntime.FlowInstance).executionId) return 0
    const { lead, run, topic, known, path } = job
    const start = group * lenses.length
    const work = assignments(job.plan, job.maxResearchers).slice(start, start + lenses.length)
    yield* Effect.forEach(work, (assignment, index) =>
      Effect.gen(function*() {
        const slot = start + index
        const report = yield* investigate(slot, {
          topic,
          path,
          lead: lead.question,
          summary: lead.summary,
          known,
          ...assignment
        }).pipe(Effect.catch((error) => Effect.succeed(error.stage)))
        yield* Store.record(run, lead.id, slot, report)
      }), { concurrency: lenses.length, discard: true })
    return work.length
  }).pipe(stage("search")), version)

const summarize = Synthesize.toLayer(({ job }) =>
  Effect.gen(function*() {
    if (!job) {
      const { executionId: run } = yield* FlowRuntime.FlowInstance
      return { run, round: (yield* Store.readTree)!.round, researchers: 0, failed: 0, added: 0 }
    }
    const { run, lead } = job
    // A termination after the SQL transaction but before the action seals must not re-plan a closed lead.
    const saved = yield* Store.completed(run)
    if (saved) return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Receipt))(saved)
    yield* Store.setStage(run, "synthesizing")
    const tree = (yield* Store.readTree)!
    const { findings, added, errors } = yield* Store.results(run)
    const researchers = assignments(job.plan, job.maxResearchers).length
    const failed = errors.length
    if (failed === researchers) return yield* new ResearchError({ stage: errors[0]!.outcome })
    if (failed * 10 > researchers * 3) return yield* new ResearchError({ stage: "insufficient-reports" })
    const receipt = { run, round: tree.round + 1, researchers, failed, added }
    let current: Tree = tree
    let id: number | null = lead.id
    while (id !== null) {
      const direct = id === lead.id
      const subject: Lead = current.leads[id]!
      const review = yield* synthesize(id, {
        path: lineage(current, subject),
        lead: subject,
        children: childrenOf(current, id),
        previous: yield* Store.memory(id, run),
        ...(direct ? { findings, failed, researchers, briefs: job.plan.briefs } : {})
      })
      const summary = yield* Store.checkReferences(review.summary)
      if (!summary) return yield* new ResearchError({ stage: "invalid-references" })
      const update = apply(current, id, { ...review, summary }, direct ? { fresh: added, failed } : undefined)
      current = update.tree
      id = update.parent
    }
    if (!(yield* Store.commit(run, current, JSON.stringify(receipt)))) {
      return yield* new ResearchError({ stage: "write-conflict" })
    }
    yield* Effect.logInfo("research.complete").pipe(Effect.annotateLogs(receipt))
    return receipt
  }).pipe(stage("synthesis", job?.run)), version)

export const layer = Layer.mergeAll(prepare, search, summarize)
