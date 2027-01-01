/**
 * A run parked under one build resumes under the next.
 *
 * The plan record names where each node was declared, and a rebuild moves
 * those sites without changing the flow: a bundler that adds a line above a
 * flow shifts every declaration below it. Those sites are provenance, never
 * identity, so a resume compares the structural plan and lets the rebuilt
 * sites go. A real structural change is still refused with `plan_changed`.
 *
 * A production bundle is minified, and a minifier renames a callback's
 * bindings whenever unrelated code in the bundle changes. A callback is
 * identified by its source with those names erased, so a rebuilt minified
 * bundle resumes too, while a real edit to a callback is refused.
 *
 * A plan too large for one journal row is recorded page by page, so a crash
 * can leave it without its last pages. The `cut` cases stop the first build
 * there, before any step runs: a resume finishes the plan in the layout it was
 * started in, or is refused before it dispatches.
 *
 * The `undigested` cases record a complete plan without the whole graph's
 * digest, as an older or custom producer does. Nothing in the first page then
 * identifies the later ones, so a resume checks each page it rebuilds.
 *
 * Every other case parks a run on a durable deferred, reopens the store with a new
 * engine, and resumes it. The moved cases resume it on another host, whose
 * journal source differs from the one that recorded the plan. The storage
 * matrix runs the file once on SQLite and once on PostgreSQL.
 */
import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Action, DurableDeferred, Flow, FlowRuntime, Graph, Interpreter } from "@smthrs/flow"
import { Journal, JournalEvent } from "@smthrs/journal"
import { Jj } from "@smthrs/kernel"
import { Node, type Planned } from "@smthrs/plan"
import { RunStore } from "@smthrs/run-store"
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeAll, expect, it } from "vitest"
import * as EngineStore from "../src/EngineStore.ts"
import * as StepBoundary from "../src/StepBoundary.ts"
import * as TestStores from "../src/test/TestStores.ts"
import * as Minified from "./fixtures/MinifiedBuild.ts"
import * as PersistentDatabase from "./fixtures/PersistentDatabase.ts"
import * as Rebuilt from "./fixtures/RebuiltAnswerFlow.ts"
import { runPromise } from "./Sha256.ts"

const gate = DurableDeferred.make("plan-sites-gate", { success: Schema.Number })

// The first build. `fixtures/RebuiltAnswerFlow.ts` declares the same flow
// character for character, at other lines of another file.

const Ask = Action.make("plan-sites/ask", {
  payload: {},
  success: Schema.Number,
  tier: "irreversible",
  idempotencyKey: "plan-sites-ask"
})

const Double = Action.make("plan-sites/double", {
  payload: { value: Schema.Number },
  success: Schema.Number,
  idempotencyKey: "plan-sites-double-v1",
  implementationVersion: "1"
})

const then = Node.bindPlanned(Node.capture({}, (value: Planned.Planned<number>) => Double.call({ value })))
const addOne = Node.map(Node.capture({}, (value: number) => value + 1))

const Answer = Flow.make("plan-sites/answer", {
  payload: {},
  success: Schema.Number,
  body: () => Ask.call({}).pipe(then, addOne)
})

/** A later build that removed the doubling step: a real change to the plan. */
const Restructured = Flow.make("plan-sites/answer", {
  payload: {},
  success: Schema.Number,
  body: () => Ask.call({}).pipe(addOne)
})

const keep = Node.map(Node.capture({}, (value: number) => value))

/** The same answer through enough steps that its plan takes several journal pages. */
const Wide = Flow.make("plan-sites/answer", {
  payload: {},
  success: Schema.Number,
  body: () => {
    let node = Ask.call({}).pipe(then, addOne)
    for (let step = 0; step < 200; step++) node = keep(node)
    return node
  }
})

const jj = Layer.succeed(
  Jj.Jj,
  Jj.make({
    snapshot: () => Effect.succeed({ commitId: "test", changeId: "test" }),
    restore: () => Effect.void,
    diff: () => Effect.succeed(""),
    workspaceAdd: () => Effect.void,
    workspaceForget: () => Effect.void,
    status: () => Effect.succeed("")
  })
)

const executionId = "answer-run"

/** Every plan row the journal holds for the run, oldest first. */
const planRows = Effect.gen(function*() {
  const journal = yield* Journal.Journal
  const page = yield* journal.entries({ runId: JournalEvent.RunId.make(executionId), limit: 1000 })
  return page.entries
    .filter((entry) =>
      entry.eventType === "flows.engine.plan-recorded" || entry.eventType === "flows.engine.subgraph-appended"
    )
    .map((entry) => ({
      eventType: entry.eventType,
      sourceId: entry.sourceId,
      payload: entry.payload,
      meta: entry.meta
    }))
})

const sites = (flow: Flow.Any) => Graph.nodes(Graph.build(flow, {})).map((node) => node.declaredAt)

/** A bundle's sites: one file, lines that have nothing to do with this one's. */
const bundleSites = (event: JournalEvent.Input): JournalEvent.Input => {
  const payload = structuredClone(event.payload) as { graph: { nodes: Array<Record<string, unknown>> } }
  payload.graph.nodes.forEach((node, index) => {
    node["declaredAt"] = { path: "DevChatApi.js", line: 49 + index }
  })
  return { ...event, payload }
}

/** Which page of a plan `event` records, if it records one. */
const pageIndex = (event: JournalEvent.Input): number | undefined =>
  event.eventType === "flows.engine.plan-recorded" || event.eventType === "flows.engine.subgraph-appended"
    ? Number(String(event.sourceId).split("/").at(-1))
    : undefined

/** A page of a build whose page boundary falls one node earlier. */
const shortened = (event: JournalEvent.Input): JournalEvent.Input => {
  const payload = structuredClone(event.payload) as { graph: { nodes: Array<Record<string, unknown>> } }
  payload.graph.nodes.pop()
  return { ...event, payload }
}

/** A page written under a source that is not the plan's, which leaves the plan without it. */
const elsewhere = (event: JournalEvent.Input): JournalEvent.Input => ({
  ...event,
  sourceId: `elsewhere/${String(event.sourceId)}` as JournalEvent.Input["sourceId"]
})

/** A page written at an index past the plan's last, which leaves its own index empty. */
const misnumbered = (event: JournalEvent.Input): JournalEvent.Input => ({
  ...event,
  sourceId: `${String(event.sourceId)}00` as JournalEvent.Input["sourceId"]
})

/** The event as a producer that records no whole-graph digest writes it. */
const undigested = (event: JournalEvent.Input): JournalEvent.Input => {
  if (event.eventType !== "flows.engine.plan-recorded") return event
  const { digest: _digest, ...payload } = event.payload as Record<string, unknown>
  return { ...event, payload }
}

/** Other plans whose sources end like the walk's plan slot: a verifier's observation and a scheduler's plan. */
const lookalikes = (event: JournalEvent.Input): ReadonlyArray<JournalEvent.Input> => {
  const payload = { ...(event.payload as Record<string, unknown>), digest: "another plan" }
  return [
    { ...event, sourceId: "plan-sites/replay-only/plan/0/0" as JournalEvent.Input["sourceId"], payload },
    {
      ...event,
      sourceId: "plan-sites/scheduler/plan/0/0" as JournalEvent.Input["sourceId"],
      payload: { ...payload, planId: "0/0" }
    }
  ]
}

/** A build of the answer flow: the flow and the actions it calls. */
interface Build {
  readonly Answer: typeof Answer
  readonly Ask: typeof Ask
  readonly Double: typeof Double
}

/** A minified build, typed as the test file's: the same declarations under other tags. */
const minify = async (options?: Parameters<typeof Minified.build>[0]): Promise<Build> =>
  (await Minified.build(options)) as unknown as Build

const testFile: Build = { Answer, Ask, Double }

const wide: Build = { ...testFile, Answer: Wide }

/**
 * The minified builds: the fixture alone, the fixture beside unrelated code,
 * and that second build with a real edit to the mapper.
 */
let minified: { readonly alone: Build; readonly beside: Build; readonly edited: Build }

beforeAll(async () => {
  minified = {
    alone: await minify(),
    beside: await minify({ beside: Minified.unrelated }),
    edited: await minify({
      beside: Minified.unrelated,
      edit: (source) => source.replace("value + this.step", "value - this.step")
    })
  }
})

interface Scenario {
  readonly first: () => Build
  readonly resumed: () => Build
  /** The first build's plan record carries a bundle's sites. */
  readonly bundled?: boolean
  /** The resuming host cannot place its sources under a root. */
  readonly unrooted?: boolean
  /** The run resumes on another host, which journals under its own source. */
  readonly moved?: boolean
  /** The journal holds {@link lookalikes} ahead of the first build's plan record. */
  readonly lookalikes?: boolean
  /** What the first build writes for each page of its plan, by index; `undefined` stops it before the write. */
  readonly page?: (event: JournalEvent.Input, index: number) => JournalEvent.Input | undefined
  /** How many plan rows the first build leaves, when it does not record every page. */
  readonly rows?: number
  /** Both builds record their plan without the whole graph's digest. */
  readonly undigested?: boolean
  /** The resume writes the pages the first build did not. */
  readonly recovered?: boolean
  /** How the resume ends: it completes, or the rebuilt plan is refused. */
  readonly outcome: "completed" | "plan_changed"
}

const scenarios: Record<string, Scenario> = {
  relocated: { first: () => testFile, resumed: () => Rebuilt, outcome: "completed" },
  unrooted: { first: () => testFile, resumed: () => Rebuilt, unrooted: true, outcome: "completed" },
  "earlier-bundle": { first: () => testFile, resumed: () => testFile, bundled: true, outcome: "completed" },
  restructured: {
    first: () => testFile,
    resumed: () => ({ ...testFile, Answer: Restructured }),
    outcome: "plan_changed"
  },
  minified: { first: () => minified.alone, resumed: () => minified.beside, outcome: "completed" },
  "minified-edited": { first: () => minified.alone, resumed: () => minified.edited, outcome: "plan_changed" },
  "moved-unchanged": { first: () => testFile, resumed: () => testFile, moved: true, outcome: "completed" },
  "moved-relocated": { first: () => testFile, resumed: () => Rebuilt, moved: true, outcome: "completed" },
  "moved-lookalikes": {
    first: () => testFile,
    resumed: () => testFile,
    moved: true,
    lookalikes: true,
    outcome: "completed"
  },
  "repaged-complete": {
    first: () => wide,
    resumed: () => wide,
    moved: true,
    page: shortened,
    outcome: "completed"
  },
  "cut-unchanged": {
    first: () => wide,
    resumed: () => wide,
    moved: true,
    page: (event, index) => index < 2 ? event : undefined,
    rows: 2,
    recovered: true,
    outcome: "completed"
  },
  "cut-relocated": {
    first: () => wide,
    resumed: () => wide,
    page: (event, index) => index < 1 ? bundleSites(event) : undefined,
    rows: 1,
    recovered: true,
    outcome: "completed"
  },
  "cut-repaged-header": {
    first: () => wide,
    resumed: () => wide,
    page: (event, index) => index < 1 ? shortened(event) : undefined,
    rows: 1,
    outcome: "plan_changed"
  },
  "cut-repaged-continuation": {
    first: () => wide,
    resumed: () => wide,
    page: (event, index) => index === 0 ? event : index === 1 ? shortened(event) : undefined,
    rows: 2,
    outcome: "plan_changed"
  },
  "cut-gapped": {
    first: () => wide,
    resumed: () => wide,
    page: (event, index) => index === 1 ? elsewhere(event) : index < 3 ? event : undefined,
    rows: 3,
    outcome: "plan_changed"
  },
  "undigested-relocated": {
    first: () => wide,
    resumed: () => wide,
    moved: true,
    undigested: true,
    page: (event, index) => index === 0 ? event : bundleSites(event),
    outcome: "completed"
  },
  "undigested-changed-continuation": {
    first: () => wide,
    resumed: () => wide,
    undigested: true,
    page: (event, index) => index === 1 ? shortened(event) : event,
    outcome: "plan_changed"
  },
  "undigested-missing-continuation": {
    first: () => wide,
    resumed: () => wide,
    undigested: true,
    page: (event, index) => index === 1 ? misnumbered(event) : event,
    outcome: "plan_changed"
  },
  "moved-restructured": {
    first: () => testFile,
    resumed: () => ({ ...testFile, Answer: Restructured }),
    moved: true,
    outcome: "plan_changed"
  }
}

it.each(Object.keys(scenarios))(
  "resumes a parked run whose plan was rebuilt: %s",
  async (name) => {
    const scenario = scenarios[name]!
    const root = await mkdtemp(join(tmpdir(), "smithers-plan-sites-"))
    const filename = PersistentDatabase.filename(join(root, "state.sqlite"))
    const dispatched = { ask: 0, double: 0 }

    const drive = (first: boolean) =>
      Effect.scoped(Effect.gen(function*() {
        const stored = yield* Journal.Journal
        const journal: Journal.Service = scenario.undigested === true
          ? { ...stored, emitDurable: (event, owner) => stored.emitDurable(undigested(event), owner) }
          : stored
        const recording: Journal.Service = first && scenario.bundled === true
          ? {
            ...journal,
            emitDurable: (event, owner) =>
              journal.emitDurable(event.eventType === "flows.engine.plan-recorded" ? bundleSites(event) : event, owner)
          }
          : first && scenario.lookalikes === true
          ? {
            ...journal,
            emitDurable: (event, owner) =>
              event.eventType === "flows.engine.plan-recorded"
                ? Effect.andThen(
                  Effect.forEach(lookalikes(event), (row) => journal.emitDurable(row, owner)),
                  journal.emitDurable(event, owner)
                )
                : journal.emitDurable(event, owner)
          }
          : first && scenario.page !== undefined
          ? {
            ...journal,
            emitDurable: (event, owner) => {
              const index = pageIndex(event)
              const written = index === undefined ? event : scenario.page!(event, index)
              return written === undefined ? Effect.interrupt : journal.emitDurable(written, owner)
            }
          }
          : journal
        const host = !first && scenario.moved === true ? "plan-sites-moved" : "plan-sites"
        const engine = yield* EngineStore.make({
          owner: { hostId: host },
          journalSource: host,
          isAlive: () => Effect.succeed(false),
          // A host that cannot place its sources under a root records no sites.
          declarationRoot: !first && scenario.unrooted === true ? "/no/such/root" : process.cwd(),
          sourceRevision: scenario.page === undefined ? undefined : first ? "tree-1" : "tree-2"
        }).pipe(Effect.provideService(Journal.Journal, recording))
        const build = first ? scenario.first() : scenario.resumed()
        const flow = build.Answer
        const layer = Layer.mergeAll(
          build.Ask.toLayer(() =>
            Effect.sync(() => {
              dispatched.ask++
            }).pipe(Effect.andThen(DurableDeferred.await(gate)))
          ),
          build.Double.toLayer(({ value }) =>
            Effect.sync(() => {
              dispatched.double++
              return value * 2
            }), { implementationVersion: "1" }),
          Interpreter.layer(flow)
        ).pipe(
          Layer.provideMerge(Action.layerImplementations),
          Layer.provideMerge(Layer.succeed(FlowRuntime.FlowRuntime, engine))
        )
        return yield* Effect.gen(function*() {
          const runs = yield* RunStore.RunStore
          if (first) {
            yield* flow.execute({}, { executionId, discard: true })
            yield* TestDatabase.until(Effect.map(runs.get(executionId), (row) => row.status === "suspended"))
            return { status: (yield* runs.get(executionId)).status, plan: yield* planRows, result: undefined }
          }
          yield* engine.deferredDone(gate, {
            flowName: flow._tag,
            executionId,
            deferredName: gate.name,
            exit: Exit.succeed(4)
          })
          yield* TestDatabase.until(
            Effect.map(runs.get(executionId), (row) => row.status !== "suspended" && row.status !== "running")
          )
          return {
            status: (yield* runs.get(executionId)).status,
            plan: yield* planRows,
            result: yield* engine.poll(flow, executionId)
          }
        }).pipe(Effect.provide(layer))
      })).pipe(
        Effect.provide(jj),
        Effect.provide(StepBoundary.layerTest()),
        Effect.provide(TestStores.layerAt(filename)),
        Effect.orDie
      )

    try {
      const parked = await runPromise(drive(true))
      expect(parked.status).toBe("suspended")
      const header = parked.plan[0]!.payload as { readonly nodes: number; readonly pages: number }
      if (scenario.page === undefined) {
        expect(parked.plan).toHaveLength(scenario.lookalikes === true ? 3 : 1)
      } else {
        expect(header.pages).toBeGreaterThan(2)
        expect(parked.plan).toHaveLength(scenario.rows ?? header.pages)
      }
      if (scenario.first() === testFile) {
        // The parked record carries its sites inside the content a resume compares.
        const recorded = parked.plan[0]!.payload as { graph: { nodes: Array<{ declaredAt?: unknown }> } }
        expect(recorded.graph.nodes.some((node) => node.declaredAt !== undefined)).toBe(true)
      }
      if (name === "relocated") {
        // The rebuilt sites really are elsewhere: another file and other lines.
        const before = sites(Answer).filter((site) => site !== undefined)
        const after = sites(Rebuilt.Answer).filter((site) => site !== undefined)
        expect(after).toHaveLength(before.length)
        after.forEach((site, index) => {
          expect(site!.path).not.toBe(before[index]!.path)
          expect(site!.line).not.toBe(before[index]!.line)
        })
      }
      if (name === "minified") {
        // The rebuilt callbacks really read differently: the minifier renamed them.
        expect(String(minified.beside.Answer.body)).not.toBe(String(minified.alone.Answer.body))
      }
      const asked = dispatched.ask

      const resumed = await runPromise(drive(false))
      // The first build's record stands, unrewritten, whatever happened next.
      expect(resumed.plan.slice(0, parked.plan.length)).toEqual(parked.plan)
      expect(resumed.plan).toHaveLength(scenario.recovered === true ? header.pages : parked.plan.length)
      if (scenario.recovered === true) {
        // Every page is there once, under the producer that began the plan.
        const first = String(parked.plan[0]!.sourceId)
        expect(resumed.plan.map((row) => String(row.sourceId))).toEqual(
          resumed.plan.map((_, index) => first.replace(/0$/, String(index)))
        )
        // Together they hold the whole graph, and each names the tree its own writer read.
        const graphs = resumed.plan.map((row) =>
          (row.payload as { graph: { nodes: Array<{ id: string }>; sourceRevision: string } }).graph
        )
        expect(new Set(graphs.flatMap((graph) => graph.nodes.map((node) => node.id))).size).toBe(header.nodes)
        expect(graphs.map((graph) => graph.sourceRevision)).toEqual(
          graphs.map((_, index) => index < parked.plan.length ? "tree-1" : "tree-2")
        )
      }
      if (scenario.outcome === "plan_changed") {
        expect(resumed.status).toBe("failed")
        expect(dispatched).toEqual({ ask: asked, double: 0 })
        // What a caller polling the run sees: a settled failure that says why,
        // decoded from the stored row as the interpreter's own typed refusal.
        const polled = Option.getOrThrow(resumed.result!)
        if (polled._tag !== "Complete" || Exit.isSuccess(polled.exit)) throw new Error("the run did not fail")
        expect(Interpreter.refusalCode(polled.exit.cause)).toEqual(Option.some("plan_changed"))
        expect(Cause.squash(polled.exit.cause)).toBeInstanceOf(Interpreter.InterpreterError)
        expect(Cause.squash(polled.exit.cause)).toMatchObject({
          code: "plan_changed",
          flow: scenario.resumed().Answer._tag
        })
        return
      }
      expect(resumed.status).toBe("completed")
      expect(dispatched).toEqual({ ask: asked + 1, double: 1 })
      expect(resumed.result).toMatchObject({
        _tag: "Some",
        value: { _tag: "Complete", exit: { _tag: "Success", value: 9 } }
      })
    } finally {
      await PersistentDatabase.remove(filename)
      await rm(root, { recursive: true, force: true })
    }
  }
)
