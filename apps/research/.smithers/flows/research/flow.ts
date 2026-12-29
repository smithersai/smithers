import { Action, Flow, FlowRuntime } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Clock, Effect, Layer, Schema } from "effect"
import { answer, investigate, plan, ResearchError, synthesize } from "../../../src/agents.ts"
import { type Decision, decide, type Outcome } from "../../../src/ledger.ts"
import { checkQuote } from "../../../src/pages.ts"
import * as Store from "../../../src/store.ts"
import {
  apply,
  assignments,
  briefsFor,
  childrenOf,
  Lead,
  lenses,
  next,
  normalize,
  reopen,
  revisiting,
  Request,
  type Tree
} from "../../../src/tree.ts"

const version = { implementationVersion: "research/v2" }
const Job = Schema.Struct({
  run: Schema.String,
  topic: Schema.String,
  path: Schema.Array(Schema.String),
  lead: Lead,
  /** Empty when the planner had nothing new to ask. The pass still counts, so an exhausted lead can close. */
  plan: Schema.Struct({ briefs: Schema.Array(Schema.String) }),
  maxResearchers: Schema.Int,
  known: Schema.Array(Schema.String)
})
const Receipt = Schema.Struct({
  run: Schema.String,
  round: Schema.Int,
  researchers: Schema.Int,
  failed: Schema.Int,
  added: Schema.Int,
  /** What the pass did to the answer. Absent until the ledger has recorded it. */
  answer: Schema.optionalKey(Schema.String)
})

const Reread = Action.make("research/Reread", {
  ...version,
  payload: Request,
  success: Schema.Int,
  error: ResearchError
})
const Prepare = Action.make("research/Prepare", {
  ...version,
  payload: { request: Request, reread: Schema.Int },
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
const Answer = Action.make("research/Answer", {
  ...version,
  payload: { job: Schema.NullOr(Job), receipt: Receipt, reread: Schema.Int, topic: Schema.String },
  success: Receipt,
  error: ResearchError
})

export default Flow.make("research", {
  description: "Reread the cited pages, investigate a lead and record what changed the answer.",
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
    // Rereading comes first. A cited passage that has disappeared can reopen a closed question.
    Reread.call(input).pipe(
      Node.bindPlanned(Node.capture({ ...version, ...input }, (reread) =>
        Prepare.call({ request: input, reread }).pipe(
          Node.bindPlanned(Node.capture({ ...version, topic: input.topic, maxResearchers: input.maxResearchers }, (job) => {
            // A bounded group ends at a durable boundary, where the Cloudflare drive can yield.
            let search = Search.call({ job, group: 0 })
            for (let group = 1; group * lenses.length < input.maxResearchers; group++) {
              search = Node.andThen(search, Search.call({ job, group }))
            }
            return Node.andThen(search, Synthesize.call({ job })).pipe(
              Node.bindPlanned(Node.capture({ ...version, topic: input.topic }, (receipt) =>
                Answer.call({ job, receipt, reread, topic: input.topic })))
            )
          }))
        )))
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

/** Looks again at every passage the answer rests on. No model is involved. */
const reread = Reread.toLayer((input) =>
  Effect.gen(function*() {
    const tree = yield* Store.open(input)
    if (tree.leads[0]?.question !== input.topic) return yield* new ResearchError({ stage: "topic-conflict" })
    const cited = yield* Store.citedQuotes
    yield* Effect.forEach(cited, ({ id, quote, url }) =>
      Effect.flatMap(checkQuote(url, quote), (check) => Store.reread(id, check)), { concurrency: 5, discard: true })
    return cited.length
  }).pipe(stage("reread")), version)

const day = 86_400_000

const unique = (briefs: readonly string[]) => [...new Map(briefs.map((brief) => [normalize(brief), brief])).values()]

/** A closed question is searched again when a source it relied on disappears, or when it is due for another look. */
const reopened = (tree: Tree, revisitDays: number | undefined) =>
  Effect.gen(function*() {
    const { departed } = yield* Store.standing
    const searched = yield* Store.lastSearch
    // A campaign closed before the ledger existed has never been searched for an answer.
    const due = searched === undefined ||
      (revisitDays !== undefined && (yield* Clock.currentTimeMillis) - searched >= revisitDays * day)
    // One search per loss. A pass that searched and then failed to weigh the loss asks the model again, not the web.
    const unanswered = departed.some((since) => since > (searched ?? 0))
    if (!unanswered && !due) return undefined
    const lead = reopen(tree, unanswered ? "lost" : "due")
    yield* Store.saveLead(lead)
    return { ...tree, leads: [lead, ...tree.leads.slice(1)] }
  })

const prepare = Prepare.toLayer(({ request: input }) =>
  Effect.gen(function*() {
    const { executionId: run } = yield* FlowRuntime.FlowInstance
    let tree: Tree = yield* Store.open(input)
    let lead = next(tree)
    if (!lead) {
      tree = (yield* reopened(tree, input.revisitDays)) ?? tree
      lead = next(tree)
    }
    if (!lead) return null
    // Read from the lead, so a pass that was interrupted or whose plan failed asks the same way when it runs again.
    const revisit = revisiting(lead)
    const path = lineage(tree, lead)
    const base = { topic: input.topic, maxResearchers: input.maxResearchers }
    const pending = yield* Store.pending(lead.id, tree.round + 1)
    if (pending) return { ...base, ...pending, lead, path, known: [] }
    yield* Store.begin(run, lead.id, tree.round + 1)
    const history = yield* Store.memory(lead.id, run)
    const { least: minBriefs, most: maxBriefs } = briefsFor(input.maxResearchers)
    const parent = lead.parent === null ? undefined : tree.leads[lead.parent]
    const context = {
      path,
      lead,
      history,
      children: childrenOf(tree, lead.id),
      minBriefs,
      maxBriefs,
      ...(revisit ? { revisit } : {}),
      ...(parent ? { parentSummary: parent.summary, parentEvidence: (yield* Store.memory(parent.id, run)).best } : {})
    }
    const proposed = yield* plan(lead.id, context)
    // The web may have changed since a closed question was asked, so asking it again is not a repeat.
    let briefs = revisit ? unique(proposed.briefs) : yield* Store.novel(run, proposed.briefs)
    if (briefs.length < minBriefs) {
      const reserve = yield* plan(lead.id, {
        ...context,
        replaceRepeated: proposed.briefs,
        instruction: `Previous questions overlap prior research. Propose ${minBriefs} entirely different questions.`
      })
      briefs = unique([...briefs, ...yield* Store.novel(run, reserve.briefs)])
    }
    const selected = { briefs: briefs.slice(0, maxBriefs) }
    const count = assignments(selected, input.maxResearchers).length
    yield* Store.remember(run, lead.id, selected.briefs, count)
    const known = [...history.best, ...history.recent, ...history.project, ...context.parentEvidence ?? []]
      .map(({ claim }) => String(claim))
    return { ...base, lead, path, plan: selected, run, known: [...new Set(known)] }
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
        // A program looks for each quote on its page. The researcher's own word is not enough.
        const checks = typeof report === "string" ? [] : yield* Effect.forEach(
          report.findings,
          ({ quote, url }) => quote ? checkQuote(url, quote) : Effect.succeed(undefined),
          { concurrency: 3 }
        )
        yield* Store.record(run, lead.id, slot, report, checks)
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
    if (failed && failed === researchers) return yield* new ResearchError({ stage: errors[0]!.outcome })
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

/** Passes in a row that may ask about the same evidence without a usable reply. */
const patience = 3
const undecided = (outcome: Outcome) => outcome === "unweighed" || outcome === "unsupported"

/** Settles what this pass does to the answer. The model proposes and {@link decide} disposes. */
const conclude = Answer.toLayer(({ job, receipt, reread, topic }) =>
  Effect.gen(function*() {
    const { executionId: run } = yield* FlowRuntime.FlowInstance
    const saved = yield* Store.answered(run)
    if (saved) return { ...receipt, answer: saved }
    const { arrived, cited, current, departed, ground, latest, turn, weighed } = yield* Store.standing
    const considered = { searched: job ? receipt.researchers : 0, fresh: arrived.length, reread }
    const settle = (decision: Decision, reason: string) =>
      Effect.gen(function*() {
        // Evidence counts as weighed only once a usable decision was reached. Otherwise the next pass weighs it.
        yield* Store.conclude(run, decision, reason, {
          ...considered,
          ...(undecided(decision.outcome) ? { fresh: 0, turn: weighed } : { turn })
        })
        yield* Effect.logInfo("research.answer").pipe(Effect.annotateLogs({ run, outcome: decision.outcome }))
        return { ...receipt, answer: decision.outcome }
      })
    // Nothing arrived and nothing was lost, so there is nothing to ask a model.
    if (!arrived.length && !departed.length) {
      return yield* settle(
        { outcome: current ? "held" : "unsupported", text: current?.text ?? "", because: [] },
        job && !receipt.researchers ?
          "The planner had no new search to propose."
          : current
          ? "No new evidence."
          : "No quoted passage has been located on its page yet."
      )
    }
    // A reply that keeps failing on the same evidence is not worth buying on every tick. The next search tries again.
    const tries = yield* Store.history(patience)
    if (!job && tries.length === patience && tries.every(({ at, outcome }) => undecided(outcome) && at > latest)) {
      return yield* settle({ outcome: tries[0]!.outcome, text: current?.text ?? "", because: [] }, tries[0]!.reason)
    }
    const evidence = yield* Store.grounds(new Set([...ground.fresh, ...cited].filter((id) => ground.found.has(id))))
    // The model can only vouch for passages it was given.
    const quotes = new Map(evidence.map(({ id, quote }) => [id, quote]))
    const shown = { ...ground, found: new Set(quotes.keys()), quotes, question: topic }
    const input = {
      question: topic,
      current: current?.text ?? null,
      evidence: evidence.map(({ claim, id, quote, url }) => ({ id, claim, quote, url })),
      fresh: [...ground.fresh],
      lost: yield* Store.evidence([...ground.lost])
    }
    const judge = (attempt: number, problem?: string) =>
      answer(attempt, problem ? { ...input, problem } : input).pipe(
        Effect.map((proposal) => ({ decision: decide(current?.text, proposal, shown), reason: proposal.reason })),
        // The pass has already banked its evidence. A bad reply here must not discard it or hide that it happened.
        Effect.catch((error) =>
          Effect.succeed({
            decision: {
              outcome: "unweighed",
              text: current?.text ?? "",
              because: [],
              problem: "The reply was not the JSON object described, or the answer was longer than 700 characters."
            } satisfies Decision,
            reason: error.stage
          })
        )
      )
    let result = yield* judge(0)
    if (result.decision.problem) result = yield* judge(1, result.decision.problem)
    const { decision, reason } = result
    return yield* settle(decision, decision.outcome === "unsupported" ? `A draft answer was discarded. ${decision.problem}` : reason)
  }).pipe(stage("answer")), version)

export const layer = Layer.mergeAll(reread, prepare, search, summarize, conclude)
