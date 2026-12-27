/**
 * A host checks current source before explicit code adoption. Retained approved
 * modules remain resumable after source deletion; adopting edited code keeps
 * the durable child identity and replays already completed actions.
 */
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import { Control, ControlRuntime } from "@smthrs/control"
import { CodeDrift } from "@smthrs/control/ControlError"
import type { RunId } from "@smthrs/control/ControlSchema"
import * as Descriptor from "@smthrs/registry/Descriptor"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Layer, References } from "effect"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { expect, it, onTestFailed } from "vitest"

import * as NodeControl from "../src/NodeControl.ts"

const writeFlow = (root: string, prompt: string) => {
  const directory = join(root, ".smithers", "flows", "review")
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, "flow.mdx"),
    `---\ndescription: ${prompt}\nmodel: anthropic:test-model\n---\n${prompt}\n`
  )
}

/** Launches and parks a `review` run, runs `edit`, and reads the drift and the run. */
const afterEdit = async (edit: (root: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), "smithers-drift-live-"))
  try {
    writeFlow(root, "Original review")
    const registry = NodeControl.layerRegistry(root)
    const engine = NodeControl.engineDurable(root, registry)
    return await Effect.runPromise(
      Effect.gen(function*() {
        const runtime = yield* ControlRuntime.ControlRuntime
        const { card } = yield* runtime.plan({ flowId: "review", input: {} })
        const token = yield* runtime.lookupApproval(card.approval.target)
        yield* runtime.resolveApproval(token, "approved", yield* runtime.stampPrincipal(), "run")
        const launched = yield* runtime.launch(card.planId, card.digest, card.envelope)
        if (launched._tag !== "Started") return yield* Effect.die(`expected a started run, got ${launched._tag}`)
        const runId: RunId = launched.run.runId
        yield* runtime.writeStatus(runId, yield* runtime.claimFence(runId), "parked")
        yield* Effect.sync(() => edit(root))
        const drift = yield* runtime.codeDrift(runId)
        const discovery = yield* Registry.Registry
        // Rescanned here only to learn the digest now on disk.
        yield* discovery.refresh()
        const current = yield* discovery.getOption("review")
        return {
          card,
          drift,
          after: yield* runtime.getRun(runId),
          current: current._tag === "Some" ? Descriptor.executionDigest(current.value) : undefined
        }
      }).pipe(Effect.provide(Layer.merge(engine.runtime, registry)), Effect.scoped)
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

it("refuses a flow edited on disk while the host stayed up", async () => {
  const { card, drift, after, current } = await afterEdit((root) => writeFlow(root, "Edited review"))
  expect(current).not.toBe(card.executionDigest)
  expect(drift).toEqual(
    new CodeDrift({ runId: after.runId, flowId: "review", recorded: card.executionDigest, current })
  )
  expect(after.status).toBe("parked")
  expect(after.ownerId).toBeUndefined()
})

it("refuses a flow deleted from disk while the host stayed up", async () => {
  const { card, drift, after } = await afterEdit((root) =>
    rmSync(join(root, ".smithers", "flows", "review"), { recursive: true })
  )
  expect(drift).toEqual(new CodeDrift({ runId: after.runId, flowId: "review", recorded: card.executionDigest }))
  expect(after.status).toBe("parked")
})

it("passes a flow whose bytes on disk did not change", async () => {
  const { drift } = await afterEdit(() => undefined)
  expect(drift).toBeUndefined()
})

/**
 * The drift check reads the disk through a registry of its own. Refreshing the
 * one `plan` reads made a flow file a run wrote plannable on a host that does
 * not rebuild authored flows, as a plan of no nodes.
 */
// Root reads a 0o000 directory, so the unreadable step cannot happen as root.
it.skipIf(process.getuid?.() === 0)("reads drift without replacing the catalog a plan is made from", async () => {
  const root = mkdtempSync(join(tmpdir(), "smithers-drift-live-"))
  try {
    writeFlow(root, "Original review")
    const registry = NodeControl.layerRegistry(root)
    const engine = NodeControl.engineDurable(root, registry)
    const observed = await Effect.runPromise(
      Effect.gen(function*() {
        const runtime = yield* ControlRuntime.ControlRuntime
        const { card } = yield* runtime.plan({ flowId: "review", input: {} })
        const token = yield* runtime.lookupApproval(card.approval.target)
        yield* runtime.resolveApproval(token, "approved", yield* runtime.stampPrincipal(), "run")
        const launched = yield* runtime.launch(card.planId, card.digest, card.envelope)
        if (launched._tag !== "Started") return yield* Effect.die(`expected a started run, got ${launched._tag}`)
        const runId: RunId = launched.run.runId
        yield* runtime.writeStatus(runId, yield* runtime.claimFence(runId), "parked")

        // Unreadable on the first read: the same typed refusal a failed rescan gives.
        chmodSync(join(root, ".smithers", "flows"), 0o000)
        const unreadable = yield* Effect.flip(runtime.codeDrift(runId)).pipe(
          Effect.ensuring(Effect.sync(() => chmodSync(join(root, ".smithers", "flows"), 0o700)))
        )
        // Readable again, the next read is not stuck on that refusal.
        const unchanged = yield* runtime.codeDrift(runId)

        writeFlow(root, "Edited review")
        const edited = yield* runtime.codeDrift(runId)
        const replanned = yield* runtime.plan({ flowId: "review", input: {} })
        return { card, unreadable, unchanged, edited, replanned: replanned.card }
      }).pipe(Effect.provide(engine.runtime), Effect.scoped)
    )
    expect(observed.unreadable).toMatchObject({ _tag: "/control/PersistenceError" })
    expect(observed.unreadable.message).toContain("could not read source root")
    expect(observed.unchanged).toBeUndefined()
    expect(observed.edited?.recorded).toBe(observed.card.executionDigest)
    expect(observed.edited?.current).not.toBe(observed.card.executionDigest)
    // `plan` still answers from the catalog this host started with.
    expect(observed.replanned.executionDigest).toBe(observed.card.executionDigest)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A `flows/` directory missing on the first drift read is not missing for good. */
it("reads drift again once a flows directory missing on the first read returns", async () => {
  const root = mkdtempSync(join(tmpdir(), "smithers-drift-live-"))
  try {
    writeFlow(root, "Original review")
    const registry = NodeControl.layerRegistry(root)
    const engine = NodeControl.engineDurable(root, registry)
    const observed = await Effect.runPromise(
      Effect.gen(function*() {
        const runtime = yield* ControlRuntime.ControlRuntime
        const { card } = yield* runtime.plan({ flowId: "review", input: {} })
        const token = yield* runtime.lookupApproval(card.approval.target)
        yield* runtime.resolveApproval(token, "approved", yield* runtime.stampPrincipal(), "run")
        const launched = yield* runtime.launch(card.planId, card.digest, card.envelope)
        if (launched._tag !== "Started") return yield* Effect.die(`expected a started run, got ${launched._tag}`)
        const runId: RunId = launched.run.runId
        yield* runtime.writeStatus(runId, yield* runtime.claimFence(runId), "parked")

        renameSync(join(root, ".smithers", "flows"), join(root, "flows-away"))
        const missing = yield* runtime.codeDrift(runId)
        renameSync(join(root, "flows-away"), join(root, ".smithers", "flows"))
        const returned = yield* runtime.codeDrift(runId)
        return { card, runId, missing, returned }
      }).pipe(Effect.provide(engine.runtime), Effect.scoped)
    )
    expect(observed.missing).toEqual(
      new CodeDrift({ runId: observed.runId, flowId: "review", recorded: observed.card.executionDigest })
    )
    expect(observed.returned).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A module flow runs the executable this host loaded, not the file on disk, so
// its drift has two halves: the source moved, and the host's catalog did not.
const moduleSource = (root: string) =>
  `import { Action, Flow, HumanTask } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync } from "node:fs"
const First = Action.make("drift/First", {
  payload: {}, success: Schema.String, tier: "irreversible",
  implementationVersion: "first/v1", idempotencyKey: "first"
})
export const layer = Layer.merge(HumanTask.layer, First.toLayer(() => Effect.sync(() => {
  appendFileSync(${JSON.stringify(join(root, "completed-steps.txt"))}, "first\\n")
  return "first"
}), { implementationVersion: "first/v1" }))
export default Flow.make("native", {
  description: "Waits",
  capabilities: [],
  effects: { reads: [], writes: [], mode: "expected", onConflict: "serialize", tier: "irreversible" },
  payload: {},
  success: Schema.Json,
  error: HumanTask.HumanTaskFailed,
  body: Node.capture({ action: First.name, implementationVersion: "first/v1" }, () => First.call({}).pipe(
    Node.bindPlanned(Node.capture({ name: "probe" }, () =>
      HumanTask.action.call({ name: "probe", kind: "ask", prompt: "Continue?", maxAttempts: 3 })
    ))
  ))
})
`

/** A real file module and loader retain completed work across code adoption. */
const moduleHost = (root: string) => {
  mkdirSync(join(root, ".smithers", "flows", "native"), { recursive: true })
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir")
  writeFileSync(join(root, ".smithers", "flows", "native", "flow.ts"), moduleSource(root))
  return moduleLayer(root)
}

const moduleLayer = (root: string) => {
  const registry = NodeControl.layerRegistry(root)
  const engine = NodeControl.engineDurable(root, registry)
  return Layer.merge(
    NodeControl.layerControl({ root, evaluator: ScriptedJudge.layer }, registry, engine),
    Layer.merge(engine.runtime, registry)
  )
}

/** Launches `native` and waits for it to park on its human task. */
const launchParked = (idempotencyKey = "start", observe: (stage: string) => void = () => {}) =>
  Effect.gen(function*() {
    const control = yield* Control.Control
    yield* Effect.logInfo("code-drift.plan.requested")
    observe("plan native module")
    const card = yield* control.plan({ flowId: "native", input: {} }).pipe(
      Effect.tap(() => Effect.logInfo("code-drift.plan.completed"))
    )
    observe("approve native plan")
    yield* control.approve(card.approval).pipe(
      Effect.tap(() => Effect.logInfo("code-drift.approval.completed"))
    )
    observe("launch native module")
    const launched = yield* control.run({
      _tag: "Plan",
      planId: card.planId,
      digest: card.digest,
      envelope: card.envelope,
      idempotencyKey
    }).pipe(Effect.tap(() => Effect.logInfo("code-drift.launch.completed")))
    if (launched._tag !== "Accepted" || launched.runId === undefined) {
      return yield* Effect.die(`expected an accepted run, got ${launched._tag}`)
    }
    observe("await first native park")
    return {
      card,
      runId: launched.runId,
      parked: yield* settled(launched.runId).pipe(Effect.tap(() => Effect.logInfo("code-drift.launch.parked")))
    }
  })

/**
 * The run once it stops moving, and has moved since `since` when given. Read
 * off the control row: a listing reports the executor's parked view of a run
 * the control plane has already claimed.
 */
const settled = (runId: RunId, since?: number) =>
  Effect.gen(function*() {
    const runtime = yield* ControlRuntime.ControlRuntime
    for (let attempt = 0;; attempt++) {
      const run = yield* runtime.getRun(runId)
      const moved = since === undefined || run.updatedAt > since
      if (moved && run.status !== "running" && run.status !== "accepted") return run
      if (attempt >= 1_000) return yield* Effect.die(`run ${runId} never settled: ${JSON.stringify(run)}`)
      yield* Effect.sleep("10 millis")
    }
  })

/** The run as `status <run>` reports it, with the drift a resume would refuse. */
const status = (runId: RunId) =>
  Control.Control.pipe(
    Effect.flatMap((control) => control.list({ _tag: "runs", filters: { runId } })),
    Effect.map((page) => page._tag === "runs" ? page.items[0] : undefined)
  )

const onDisk = Effect.gen(function*() {
  const discovery = yield* Registry.Registry
  yield* discovery.refresh()
  const current = yield* discovery.getOption("native")
  return current._tag === "Some" ? Descriptor.executionDigest(current.value) : undefined
})

const withModuleHost = <A, E>(
  body: (root: string) => Effect.Effect<A, E, Control.Control | ControlRuntime.ControlRuntime | Registry.Registry>
) => {
  const root = mkdtempSync(join(tmpdir(), "smithers-drift-module-"))
  const host = moduleHost(root)
  return Effect.runPromise(
    body(root).pipe(Effect.provide(host), Effect.scoped, Effect.timeout("30 seconds"))
  ).finally(() => rmSync(root, { recursive: true, force: true }))
}

it("resume --allow-code-drift on an edited module flow runs it", async () => {
  const observed = await withModuleHost((root) =>
    Effect.gen(function*() {
      const control = yield* Control.Control
      const { card, runId, parked } = yield* launchParked()
      yield* Effect.sync(() =>
        writeFileSync(join(root, ".smithers", "flows", "native", "flow.ts"), `${moduleSource(root)}// adopted\n`)
      )
      const current = yield* onDisk
      const receipt = yield* control.resume({ runId, idempotencyKey: "resume", allowCodeDrift: true })
      const after = yield* settled(runId, parked.updatedAt)
      return {
        card,
        parked,
        receipt,
        current,
        after,
        reported: yield* status(runId),
        completed: readFileSync(join(root, "completed-steps.txt"), "utf8")
      }
    })
  )
  expect(observed.parked.status).toBe("parked")
  expect(observed.current).not.toBe(observed.card.executionDigest)
  expect(observed.receipt._tag).toBe("Accepted")
  // The run re-entered the edited module and parked on its task again.
  expect(observed.after.status).toBe("parked")
  expect(observed.after.executionDigest).toBe(observed.current)
  expect(observed.reported?.codeDrift).toBeUndefined()
  // Re-entering edited code preserves the completed side effect's journal.
  expect(observed.completed).toBe("first\n")
})

// Ordinary log lines may be truncated before CI reports the failed test.
// Record only fixture stages and relative times, never run IDs or payloads.
const moduleProgress = (label: string) => {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const stages: Array<{ stage: string; elapsedMs: number }> = []
  onTestFailed(({ task }) => {
    const summary = label + " progress " + JSON.stringify({ stages, elapsedMs: elapsed() })
    for (const error of task.result?.errors ?? []) error.message += "\n" + summary
    console.error(summary)
  })
  return (stage: string) => {
    stages.push({ stage, elapsedMs: elapsed() })
  }
}

it("resumes a retained module after source deletion but refuses adopting absent code", async () => {
  const mark = moduleProgress("Retained module")
  mark("construct host")
  const observed = await withModuleHost((root) =>
    Effect.gen(function*() {
      const control = yield* Control.Control
      const runtime = yield* ControlRuntime.ControlRuntime
      mark("launch and await park")
      const { card, runId, parked } = yield* launchParked("start", mark)
      mark("delete source")
      yield* Effect.sync(() => rmSync(join(root, ".smithers", "flows", "native"), { recursive: true }))
      mark("read drift")
      const drift = yield* runtime.codeDrift(runId)
      mark("resume retained module")
      const plain = yield* control.resume({ runId, idempotencyKey: "plain" })
      mark("await resumed park")
      yield* settled(runId, parked.updatedAt)
      mark("refuse absent code adoption")
      const allowed = yield* Effect.flip(control.resume({ runId, idempotencyKey: "allowed", allowCodeDrift: true }))
      mark("read resumed result")
      const result = {
        card,
        runId,
        drift,
        plain,
        allowed,
        after: yield* settled(runId),
        reported: yield* status(runId)
      }
      mark("close host")
      return result
    })
  )
  const refusal = new CodeDrift({ runId: observed.runId, flowId: "native", recorded: observed.card.executionDigest })
  expect(observed.drift).toBeUndefined()
  expect(observed.plain._tag).toBe("Accepted")
  // There is no code to adopt: the run is left where it was, not accepted to fail.
  expect(observed.allowed).toEqual(refusal)
  expect(observed.after.status).toBe("parked")
  expect(observed.after.ownerId).toBeUndefined()
  expect(observed.reported?.codeDrift).toBeUndefined()
})

it("a round of a run that adopted drift runs the adopted code the check admitted", async () => {
  const observed = await withModuleHost((root) =>
    Effect.gen(function*() {
      const control = yield* Control.Control
      const runtime = yield* ControlRuntime.ControlRuntime
      const { runId, parked } = yield* launchParked()
      yield* Effect.sync(() =>
        writeFileSync(join(root, ".smithers", "flows", "native", "flow.ts"), `${moduleSource(root)}// adopted\n`)
      )
      yield* control.resume({ runId, idempotencyKey: "resume", allowCodeDrift: true })
      const adopted = yield* settled(runId, parked.updatedAt)
      // What the engine writes for a trampoline round or fork: engine state,
      // a parent, and no control summary of its own.
      yield* Effect.sync(() => {
        const database = new DatabaseSync(NodeControl.databasePath(root))
        try {
          database.prepare(
            "INSERT INTO flows_runs (run_id, status, created_at_ms, parent_run_id, state_json) VALUES (?, 'suspended', 1, ?, ?)"
          ).run("round-1", runId, JSON.stringify({ version: 1, flowName: "native", payload: {} }))
        } finally {
          database.close()
        }
      })
      const round = "round-1" as RunId
      return {
        adopted,
        drift: yield* runtime.codeDrift(round),
        own: (yield* runtime.getRun(round)).executionDigest,
        executes: yield* runtime.recordedCode(round)
      }
    })
  )
  expect(observed.adopted.status).toBe("parked")
  // The check admits the round on its parent's adopted code, and the identity
  // the executor enters is that same code, not the row's own (none).
  expect(observed.drift).toBeUndefined()
  expect(observed.own).toBeUndefined()
  expect(observed.executes.executionDigest).toBe(observed.adopted.executionDigest)
})

it("an allowed drift to code this host cannot load leaves the run parked", async () => {
  const observed = await withModuleHost((root) =>
    Effect.gen(function*() {
      const control = yield* Control.Control
      const { card, runId } = yield* launchParked()
      yield* Effect.sync(() =>
        writeFileSync(
          join(root, ".smithers", "flows", "native", "flow.ts"),
          `${moduleSource(root)}throw new Error("the entry does not load")\n`
        )
      )
      const refused = yield* Effect.flip(control.resume({ runId, idempotencyKey: "allowed", allowCodeDrift: true }))
      return { card, refused, after: yield* settled(runId) }
    })
  )
  expect(observed.refused).toMatchObject({ _tag: "/control/CodeDrift", recorded: observed.card.executionDigest })
  expect(observed.after.status).toBe("parked")
  expect(observed.after.ownerId).toBeUndefined()
  expect(observed.after.executionDigest).toBe(observed.card.executionDigest)
})

it("keeps adopted and newly planned modules replayable after the host restarts", async ({ signal }) => {
  const mark = moduleProgress("Module replay")
  // A Vitest timeout must interrupt the active host and release its scope.
  const runHost = <A, E>(body: Effect.Effect<A, E>) => Effect.runPromise(body, { signal })
  mark("construct first host")
  const root = mkdtempSync(join(tmpdir(), "smithers-drift-restart-"))
  try {
    const firstHost = moduleHost(root)
    const runs = await runHost(Effect.scoped(
      Effect.gen(function*() {
        const control = yield* Control.Control
        yield* Effect.logInfo("code-drift.restart.host-ready")
        const first = yield* launchParked("start", mark).pipe(
          Effect.tap(() => Effect.logInfo("code-drift.restart.initial-parked"))
        )
        mark("edit and adopt module")
        writeFileSync(join(root, ".smithers", "flows", "native", "flow.ts"), `${moduleSource(root)}// adopted\n`)
        yield* control.resume({ runId: first.runId, idempotencyKey: "adopt", allowCodeDrift: true }).pipe(
          Effect.tap(() => Effect.logInfo("code-drift.restart.adoption-requested"))
        )
        mark("await adopted park")
        const adopted = yield* settled(first.runId, first.parked.updatedAt).pipe(
          Effect.tap(() => Effect.logInfo("code-drift.restart.adopted-parked"))
        )
        expect(adopted.status).toBe("parked")
        mark("start second run")
        const second = yield* launchParked("second", mark).pipe(
          Effect.tap(() => Effect.logInfo("code-drift.restart.second-parked"))
        )
        expect(second.parked.status).toBe("parked")
        expect(second.card.executionDigest).toBe(adopted.executionDigest)
        expect(second.card.executionDigest).not.toBe(first.card.executionDigest)
        mark("close first host")
        return [adopted, second.parked]
      }).pipe(Effect.provide(firstHost))
    ))
    expect(readFileSync(join(root, "completed-steps.txt"), "utf8")).toBe("first\nfirst\n")
    mark("open replacement host")
    await runHost(Effect.scoped(
      Effect.gen(function*() {
        const control = yield* Control.Control
        yield* Effect.logInfo("code-drift.restart.host-ready")
        for (const [index, run] of runs.entries()) {
          const source = index === 0 ? "adopted" : "newly planned"
          mark(`resume ${source} module`)
          const resumed = yield* control.resume({ runId: run.runId, idempotencyKey: `restart-${run.runId}` }).pipe(
            Effect.tap(() => Effect.logInfo("code-drift.restart.resume-requested"))
          )
          expect(resumed._tag).toBe("Accepted")
          mark(`await ${source} replay park`)
          expect((yield* settled(run.runId, run.updatedAt)).status).toBe("parked")
          yield* Effect.logInfo("code-drift.restart.replayed-parked")
        }
        mark("close replacement host")
      }).pipe(
        Effect.provide(moduleLayer(root)),
        Effect.provideService(References.MinimumLogLevel, "Debug")
      )
    ))
    expect(readFileSync(join(root, "completed-steps.txt"), "utf8")).toBe("first\nfirst\n")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)
