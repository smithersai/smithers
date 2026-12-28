/**
 * The real `Flows.Port`: the native control host `smthrs up` drives, composed
 * for the current runtime and opened in-process. Discovery reads the registry only; warming
 * imports the project's flow modules.
 */
import * as BunControl from "@smthrs/cli/BunControl"
import * as NodeControl from "@smthrs/cli/NodeControl"
import { Control, ControlSchema } from "@smthrs/control"
import * as Diagnosis from "@smthrs/gateway/Diagnosis"
import * as RequestExecutor from "@smthrs/model/RequestExecutor"
import { executionDigest, projectFlowsDirectory } from "@smthrs/registry/Descriptor"
import * as Executable from "@smthrs/registry/Executable"
import * as MarkdownFlow from "@smthrs/registry/MarkdownFlow"
import * as Registry from "@smthrs/registry/Registry"
import { Cause, Context, Effect, Exit, Layer, type ManagedRuntime, Schema, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { existsSync } from "node:fs"
import { join } from "node:path"
import * as Approvals from "./approvals.ts"
import { tuiRuntime } from "./effect-boundary.ts"
import * as Extension from "./extension.ts"
import { FlowError, type Port, type Settled, terminal } from "./flows.ts"
import type { Host } from "./host.ts"

type ControlEvent = ControlSchema.ControlEvent
const NativeControl = process.versions.bun === undefined ? NodeControl : BunControl
interface Opened {
  readonly runtime: ManagedRuntime.ManagedRuntime<Control.Control, never>
  readonly catalog: Executable.Catalog
}

/** A control-plane or host failure as the typed error the tab shows. */
const typed = (error: unknown): FlowError => {
  if (error instanceof FlowError) return error
  const failure = Exit.isExit(error) && Exit.isFailure(error) ? Cause.squash(error.cause) : error
  const tag = (failure as { _tag?: string })?._tag ?? ""
  const message = tag.endsWith("InvalidInput")
    ? String((failure as { issue?: unknown }).issue)
    : failure instanceof Error
    ? failure.message
    : String(failure)
  return new FlowError(tag.endsWith("InvalidInput") ? "invalid_input" : "control", message || tag || "Control failed", {
    cause: failure
  })
}

const payloadOf = (event: ControlEvent): Record<string, unknown> =>
  event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {}

/** The completed run's answer: a module's committed result, or the agent's final text (as `smthrs up`). */
const answerOf = (events: ReadonlyArray<ControlEvent>): string =>
  Diagnosis.resolvedOutput(Diagnosis.digest(events)) ?? ""

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** The bound root's committed error, never a child's failure or diagnostic prose. */
const errorOf = (events: ReadonlyArray<ControlEvent>): unknown => {
  const bindings = events.filter((event) => event.kind === "control.engine.bound")
  const bound = bindings[0]
  if (bound === undefined) return undefined
  const binding = payloadOf(bound)
  if (
    binding.version !== 1 || binding.controlRunId !== bound.runId || typeof binding.executionId !== "string" ||
    bindings.some((event) => payloadOf(event).executionId !== binding.executionId)
  ) return undefined
  for (const event of events.toReversed()) {
    const bridge = payloadOf(event)
    if (
      event.kind !== "control.engine.event" || event.runId !== bound.runId || bridge.version !== 1 ||
      bridge.executionId !== binding.executionId || bridge.eventType !== "flows.engine.run-decision"
    ) continue
    const decision = record(bridge.payload)
    const fact = record(decision.executionFact)
    const observation = record(fact.observation)
    const state = record(decision.state)
    const result = record(state.result)
    const exit = record(result.exit)
    if (
      decision.decision !== "transitioned" || decision.status !== "failed" || state.version !== 1 ||
      fact.version !== 1 || (fact.baseline !== "created" && fact.baseline !== "legacy") ||
      observation.executionId !== binding.executionId || observation.status !== "failed" ||
      observation.flowName !== "agent/run" || state.flowName !== "agent/run" ||
      record(state.payload).runId !== bound.runId ||
      result._tag !== "Complete" || exit._tag !== "Failure" || !Array.isArray(exit.cause) || exit.cause.length !== 1
    ) continue
    const reason = record(exit.cause[0])
    return reason._tag === "Fail" ? reason.error : reason._tag === "Die" ? reason.defect : undefined
  }
  return undefined
}

export const make = (options: {
  readonly cwd: string
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly approvals: NonNullable<Host["approvals"]>
  /** Where `control.db` and `engine.db` live; default `<cwd>/.flows`, like `smthrs up`. */
  readonly stateRoot?: string
}, boundary = tuiRuntime): Port => {
  const judge = NodeControl.layerSeatEvaluator(options.environment).pipe(
    Layer.provide(
      process.versions.bun === undefined
        ? NodeControl.layerRebuildableRequestExecutor(NodeControl.environmentDispatcher(options.environment))
        : RequestExecutor.layer.pipe(Layer.provide(FetchHttpClient.layer))
    )
  )
  // The session's model access, which may include a key typed at the menu. Only the
  // resolver reads it: the host's own environment and the project's modules never see it.
  const seats = Layer.merge(
    NodeControl.layerSeatResolver(options.environment),
    NodeControl.layerSeatCatalog(options.environment)
  )
  const registry = () => NativeControl.layerRegistry(options.cwd)
  let opening: Promise<Opened> | undefined
  let notices: ReadonlyArray<string> = []
  // The module flows the opened host imported; a flow file added later needs a restart.
  // A markdown flow this session wrote needs only a new host, opened when nothing uses the old one.
  const changed = new Set<string>()
  /** Runs the host may still be driving. */
  const live = new Set<string>()
  /** Launches from their approval to their receipt; one may wait on a person. */
  let launching = 0
  /** Calls into the host that have not returned; each ends on its own. */
  const calls = new Set<Promise<unknown>>()
  let closing: Promise<void> = Promise.resolve()

  const open = (): Promise<Opened> => {
    if (opening !== undefined) return opening
    const pending: Promise<Opened> = (async () => {
      await closing
      let catalog: Executable.Catalog | undefined
      const modules = Executable.layer({ delegates: [], refreshable: () => false }).pipe(
        Layer.orDie,
        Layer.tap((services) =>
          Effect.sync(() => {
            catalog = Context.get(services, Executable.Catalog)
          })
        )
      )
      const runtime = boundary.makeManagedRuntime(
        NativeControl.layerControl(
          {
            root: options.cwd,
            startsRuns: true,
            approvalChannel: true,
            evaluator: judge,
            seats,
            ...(options.stateRoot === undefined ? {} : { stateRoot: options.stateRoot })
          },
          undefined,
          undefined,
          modules
        )
      )
      try {
        await runtime.runPromise(Effect.void)
        return { runtime, catalog: catalog! }
      } catch (error) {
        await runtime.dispose()
        throw error
      }
    })().catch((error) => {
      if (opening === pending) opening = undefined
      throw typed(error)
    })
    opening = pending
    return pending
  }

  const control = <A>(use: (control: Control.Service) => Effect.Effect<A, unknown>): Promise<A> => {
    const call = (async () => {
      const { runtime } = await open()
      const exit = await runtime.runPromiseExit(Control.Control.pipe(Effect.flatMap(use)))
      if (Exit.isSuccess(exit)) return exit.value
      throw typed(Cause.squash(exit.cause))
    })()
    calls.add(call)
    const settled = () => void calls.delete(call)
    call.then(settled, settled)
    return call
  }

  /** A flow's body kind in a fresh registry read; absent when no file declares it. */
  const kind = (flow: string): Promise<"markdown" | "module" | undefined> =>
    boundary.runPromise(
      Registry.Registry.pipe(Effect.flatMap((each) => each.getOption(flow)), Effect.provide(registry()))
    ).then(
      (descriptor) =>
        descriptor._tag === "None" ? undefined : descriptor.value.body._tag === "Markdown" ? "markdown" : "module",
      () => undefined
    )

  const events = (runId: string): Promise<ReadonlyArray<ControlEvent>> =>
    control((service) => service.watch({ runId, follow: false }).pipe(Stream.runCollect)).then((events) => [...events])

  /** Closes the host that listed its flows before `flow` was written, unless closing it would stop work. */
  const renew = async (flow: string): Promise<void> => {
    if (!changed.has(flow)) return
    for (const runId of live) {
      if ((await events(runId)).some((event) => terminal.has(event.kind))) live.delete(runId)
    }
    while (launching === 0 && calls.size > 0) await Promise.allSettled(calls)
    if (live.size > 0 || launching > 0) {
      throw new FlowError("busy", `${flow} was saved after the flow host opened, and other flows are using it`, {
        subject: flow
      })
    }
    // Nothing awaits between that check and this: a later call opens the next host.
    const current = opening
    opening = undefined
    changed.clear()
    if (current !== undefined) closing = current.then(({ runtime }) => runtime.dispose()).catch(() => {})
  }

  return {
    warm: () => existsSync(join(options.cwd, projectFlowsDirectory)) ? control(() => Effect.void) : Promise.resolve(),
    // Only a host that already opened: asking must never import anything.
    loaded: async () => {
      if (opening === undefined) return undefined
      const { catalog } = await opening
      return {
        flows: catalog.executables.map((entry) => ({ name: entry.descriptor.name, input: entry.input })),
        refused: catalog.refused.map((entry) => entry.flow)
      }
    },
    discover: () =>
      boundary.runPromise(
        Registry.Registry.pipe(
          Effect.flatMap((each) => Effect.all([each.list(), each.warnings()])),
          Effect.provide(registry())
        )
      ).then(
        ([listed, warnings]) => {
          notices = warnings.filter((warning) => warning.code === "retired_root").map((warning) => warning.message)
          return listed.map(Extension.project)
        },
        (error) => {
          throw typed(error)
        }
      ),
    notices: () => notices,
    // A fresh registry each read, so an edited agent file applies to the next launch.
    body: (flow) =>
      boundary.runPromise(
        Effect.gen(function*() {
          const each = yield* Registry.Registry
          const descriptor = yield* each.getOption(flow)
          if (descriptor._tag === "None") {
            return yield* Effect.fail(new FlowError("unknown_flow", `Unknown flow ${flow}`, { subject: flow }))
          }
          if (descriptor.value.body._tag !== "Markdown") {
            return yield* Effect.fail(
              new FlowError("refused", `${flow} is a module flow; run it with /flow`, { subject: flow })
            )
          }
          const body = yield* each.loadBody(flow)
          if (body._tag !== "Prompt") {
            return yield* Effect.fail(new FlowError("refused", `${flow} has no prompt body`, { subject: flow }))
          }
          const declared = descriptor.value.frontmatter["capabilities"]
          // A worker reads these instructions once and then talks, so its inputs come from the messages.
          const inputs = body.inputs?.map((input) =>
            `- ${MarkdownFlow.inputPlaceholder(input.name)}: ${JSON.stringify(input.default)}`
          )
          return {
            descriptor: Extension.project(descriptor.value),
            text: inputs === undefined
              ? body.text
              : `${body.text.trimEnd()}\n\n# Inputs\n\n${inputs.join("\n")}\n\n` +
                "Read each as this text, unless a message gives other text for it.",
            baseDirectory: body.baseDirectory,
            digest: executionDigest(descriptor.value) ?? "",
            ...(Array.isArray(declared) && declared.every((each) => typeof each === "string")
              ? { capabilities: declared }
              : typeof declared === "string"
              ? { capabilities: declared.split(/\s+/).filter((each) => each !== "") }
              : {})
          }
        }).pipe(Effect.provide(registry()))
      ).catch((error) => {
        throw typed(error)
      }),
    input: async (flow) => {
      const { catalog } = await open()
      const found = catalog.executables.find((entry) => entry.descriptor.name === flow)
      if (found !== undefined) return found.input
      // A markdown flow is a prompt flow: the control plane runs its body itself and
      // takes any JSON input, so the catalog's delegate refusal does not apply to it.
      const declared = await kind(flow)
      if (declared === "markdown") return undefined
      const refused = catalog.refused.find((entry) => entry.flow === flow)
      if (refused !== undefined) {
        const cause = refused.cause instanceof Error ?
          refused.cause.message
          : typeof refused.cause === "string"
          ? refused.cause
          : undefined
        const reason = cause?.split("\n")[0]
        throw new FlowError("refused", reason ? `${refused.message}: ${reason}` : refused.message, {
          cause: refused,
          subject: flow
        })
      }
      if (declared === "module") throw new FlowError("unloaded", `${flow} was added after start`, { subject: flow })
      throw new FlowError("unknown_flow", `Unknown flow ${flow}`, { subject: flow })
    },
    changed: (flow) => {
      // A host that has not opened reads the file when it does.
      if (opening !== undefined) changed.add(flow)
    },
    plan: async (flow, input, key) => {
      await renew(flow)
      const card = await control((service) => service.plan({ flowId: flow, input, idempotencyKey: key }))
      // Wildcards take the same y/n/a rows as every consequential envelope, in `start`.
      return { raw: card }
    },
    start: (card, source = "chat", signal) => {
      // Counted from the approval on: the host that planned this card stays open to launch it.
      launching++
      return (async () => {
        const raw = card.raw as ControlSchema.PlanCard
        try {
          await options.approvals.authorize(
            Approvals.project(raw.flowId, raw.envelope.capabilities, options.cwd, source, raw.digest),
            signal
          )
          if (signal?.aborted) throw new FlowError("stopped", "Stopped")
        } catch (error) {
          if (signal?.aborted || (error instanceof FlowError && error.code === "stopped")) {
            throw new FlowError("stopped", "Stopped")
          }
          const wrapped = typed(error)
          // The approval row's own denial, or a store that could not ask.
          const denied = wrapped.message.startsWith(Approvals.deniedPrefix)
          throw new FlowError(denied ? "denied" : "refused", wrapped.message, { cause: error, subject: raw.flowId })
        }
        const runId = await control((service) =>
          Effect.gen(function*() {
            // Scope `run`, as `smthrs up`: this launch and its whole run, not every future launch.
            const approval = { ...raw.approval, scope: "run" as const }
            yield* service.approve(approval)
            const target = approval.target
            if (target._tag !== "Plan") return yield* Effect.fail(new FlowError("launch", "Not a plan approval"))
            const receipt = yield* service.run({
              _tag: "Plan",
              planId: target.planId,
              digest: target.digest,
              envelope: target.envelope,
              idempotencyKey: approval.idempotencyKey
            })
            if ((receipt._tag === "Accepted" || receipt._tag === "AlreadyApplied") && receipt.runId !== undefined) {
              return receipt.runId
            }
            return yield* Effect.fail(
              new FlowError(
                "launch",
                receipt._tag === "Terminal"
                  ? `Run ${receipt.status}`
                  : receipt._tag === "Conflict"
                  ? receipt.message
                  : `Launch ${receipt._tag}`
              )
            )
          })
        )
        live.add(runId)
        return runId
      })().finally(() => {
        launching--
      })
    },
    approve: (approval) =>
      control((service) =>
        Schema.decodeUnknownEffect(ControlSchema.ApprovalPayload)(approval).pipe(
          Effect.flatMap((payload) => service.approve(payload)),
          Effect.flatMap((receipt) =>
            receipt._tag === "Conflict" ? Effect.fail(new FlowError("control", receipt.message)) : Effect.void
          )
        )
      ),
    resume: async (runId): Promise<{ runId: string } | Settled> => {
      const receipt = await control((service) =>
        service.resume({ runId, idempotencyKey: `tui:resume:${runId}:${Date.now()}` })
      )
      if (receipt._tag !== "Terminal") {
        const resumed = "runId" in receipt && receipt.runId !== undefined ? receipt.runId : runId
        live.add(resumed)
        return { runId: resumed }
      }
      // The engine finished before the TUI recorded it; the answer is in the journal.
      if (receipt.status === "completed") return { kind: "done", answer: answerOf(await events(runId)) }
      return receipt.status === "cancelled"
        ? { kind: "cancelled" }
        : { kind: "failed", message: `Run ${receipt.status}` }
    },
    watch: (runId, onEvent) => {
      // Nothing is retained while the run streams: a long run's history is read
      // from its journal once, when the answer or error is needed.
      const controller = new AbortController()
      // Closing the watch does not stop the run, so only its end releases the host.
      live.add(runId)
      const done = open().then(({ runtime }) => {
        if (controller.signal.aborted) return new Promise<never>(() => {})
        const program = Control.Control.pipe(
          Effect.flatMap((service) =>
            service.watch({ runId, follow: true }).pipe(
              Stream.tap((event) =>
                Effect.sync(() => {
                  onEvent(event)
                })
              ),
              Stream.filter((event) => terminal.has(event.kind)),
              Stream.runHead
            )
          )
        )
        return runtime.runPromiseExit(program, { signal: controller.signal })
      }).then(async (exit): Promise<Settled> => {
        if (Exit.isFailure(exit)) {
          throw new FlowError("control", `Control watch failed: ${typed(Cause.squash(exit.cause)).message}`)
        }
        const event = exit.value._tag === "Some" ? exit.value.value : undefined
        if (event === undefined) throw new FlowError("control", "Control watch ended")
        live.delete(runId)
        if (event.kind === "control.run.completed") return { kind: "done", answer: answerOf(await events(runId)) }
        if (event.kind === "control.run.cancelled") return { kind: "cancelled" }
        if (event.kind === "control.run.pending") return { kind: "failed", message: "Declined" }
        const payload = payloadOf(event)
        // The cause carries a stack; the tab and the coordinator get its first line.
        const cause = Diagnosis.firstLine(String(payload["cause"] ?? payload["message"] ?? "")).trim()
        return {
          kind: "failed",
          message: Diagnosis.clip(cause === "" ? "Failed" : cause, 200),
          error: errorOf(await events(runId))
        }
      })
      return {
        done,
        close: () => controller.abort()
      }
    },
    events,
    runs: async () => {
      const list = (service: Control.Service) =>
        service.list({ _tag: "runs", order: "newest", limit: 20 }).pipe(
          Effect.map((page) =>
            page._tag === "runs"
              ? page.items.map((run) => ({ runId: run.runId, flow: run.flowId, status: run.status, at: run.updatedAt }))
              : []
          )
        )
      // The open host when a run already opened it; else an observing one that imports nothing, as `smthrs ps`.
      if (opening !== undefined) return control(list)
      // Never create a store just to find it empty.
      if (!existsSync(join(options.stateRoot ?? options.cwd, ".flows", "control.db"))) return []
      return boundary.runPromise(
        Control.Control.pipe(
          Effect.flatMap(list),
          Effect.provide(
            NativeControl.layerControl({
              root: options.cwd,
              startsRuns: false,
              ...(options.stateRoot === undefined ? {} : { stateRoot: options.stateRoot })
            })
          )
        )
      ).catch((error) => {
        throw typed(error)
      })
    },
    cancel: (runId) =>
      control((service) => service.cancel({ runId, idempotencyKey: `tui:cancel:${runId}`, reason: "Stopped" })).then(
        () => undefined
      ),
    dispose: async () => {
      const current = opening
      opening = undefined
      await closing
      if (current === undefined) return
      const { runtime } = await current.catch(() => ({ runtime: undefined }))
      await runtime?.dispose()
    }
  }
}
