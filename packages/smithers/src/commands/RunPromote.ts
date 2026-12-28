/**
 * Turns one completed agent run into a reusable Markdown flow.
 *
 * A run is evidence only when its own record says so: it completed, its
 * approved plan holds the original input, its journal shows an agent was handed
 * exactly that input, and it committed an answer. {@link propose} builds the
 * flow and its offline contract from that evidence and writes nothing.
 * {@link accept} writes the same bytes, and only when a person names their
 * digest.
 *
 * The saved files hold the task and one input, `args`. The run's answer,
 * transcript, approvals and grants are never copied, so every later run plans,
 * is approved and starts fresh.
 *
 * @since 1.0.0
 */

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as AgentSession from "@smthrs/agent/AgentSession"
import * as Capability from "@smthrs/capability/Capability"
import { Control, ControlSchema } from "@smthrs/control"
import { asRecord, callScope } from "@smthrs/gateway/Diagnosis"
import * as Descriptor from "@smthrs/registry/Descriptor"
import * as MarkdownFlow from "@smthrs/registry/MarkdownFlow"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Option, type Schema } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import * as CliError from "../CliError.ts"
import * as Delegate from "../Delegate.ts"
import * as Init from "../Init.ts"
import { terminalSafeLines } from "../internal/Failure.ts"
import * as SavedFlow from "../internal/SavedFlow.ts"
import * as NodeOutput from "../NodeOutput.ts"
import * as Project from "../Project.ts"
import * as FlowContract from "./FlowContract.ts"
import * as RunReads from "./RunReads.ts"

const { refused } = SavedFlow

/**
 * Where a saved task says its input goes.
 *
 * @category constants
 * @since 1.0.0
 */
export const placeholder = SavedFlow.placeholder

/** The most task text a refusal quotes, in characters. The run's own input is at the end. */
const maximumQuotedTask = 2_000

/**
 * What a completed run proves about the task it was given.
 *
 * @category models
 * @since 1.0.0
 */
export interface Evidence {
  readonly runId: string
  readonly flowId: string
  /** The executable identity of the flow the run was approved for. */
  readonly executionDigest: string
  readonly input: Readonly<Record<string, Schema.Json>>
}

/**
 * What the operator asks a saved flow to be.
 *
 * @category models
 * @since 1.0.0
 */
export interface Request {
  readonly name: string
  /** Text in the task that becomes the `args` input. {@link propose} says when it can be left out. */
  readonly vary?: string | undefined
  /** The second value the offline check renders. */
  readonly example?: string | undefined
  readonly description?: string | undefined
  /** A narrower list than the run's flow declared. */
  readonly capabilities?: ReadonlyArray<string> | undefined
  /** An edited task template, replacing the composed one. */
  readonly template?: string | undefined
}

/**
 * One file a save writes, relative to the project root.
 *
 * @category models
 * @since 1.0.0
 */
export type File = SavedFlow.File

/**
 * A complete saved flow, checked offline and not yet written.
 *
 * @category models
 * @since 1.0.0
 */
export interface Proposal {
  readonly status: "proposed"
  readonly run: string
  readonly source: string
  readonly flow: string
  readonly vary: string
  readonly capabilities: ReadonlyArray<string>
  readonly files: ReadonlyArray<File>
  /** SHA-256 over the run, the flow name and every file's path and bytes. */
  readonly digest: string
  readonly check: FlowContract.Report
}

/**
 * A saved flow, rediscovered and checked where it was written.
 *
 * @category models
 * @since 1.0.0
 */
export interface Saved extends Omit<Proposal, "status" | "files"> {
  readonly status: "saved"
  readonly files: ReadonlyArray<string>
  /** The directory whose removal undoes the save. */
  readonly directory: string
}

const ineligible = (runId: string, reason: string): CliError.Refused =>
  refused(
    "run_not_saveable",
    `Run ${runId} cannot be saved as a flow: ${reason}. ` +
      "A saveable run is a completed local run of a Markdown flow (.smithers/flows/<name>/flow.mdx)."
  )

const isInput = (input: Schema.Json): input is Evidence["input"] =>
  typeof input === "object" && input !== null && !Array.isArray(input)

/** The stored plan a run was launched from, found through the plan listing. */
const planOf = (control: Control.Service, run: ControlSchema.RunSummary) =>
  Effect.gen(function*() {
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = yield* control.list({
        _tag: "plans",
        filters: { flowId: run.flowId },
        limit: ControlSchema.maxPageSize,
        ...(cursor === undefined ? {} : { cursor })
      })
      if (page._tag !== "plans") return undefined
      const plan = page.items.find((item) => item.card.planId === run.planId)
      if (plan !== undefined) return plan
      cursor = page.nextCursor
      if (cursor !== undefined && cursors.has(cursor)) return undefined
      if (cursor !== undefined) cursors.add(cursor)
    } while (cursor !== undefined)
    return undefined
  })

/**
 * Reads one local run's evidence, refusing a run that is unfinished, derived
 * from another, missing part of its record, or that ran no Markdown prompt.
 *
 * @category constructors
 * @since 1.0.0
 */
export const evidence = Effect.fn("RunPromote.evidence")(function*(runId: string) {
  const control = yield* Control.Control
  const run = yield* RunReads.summary(control, runId)
  if (run === undefined) return yield* refused("run_not_found", `Unknown run ${runId}`)
  // An engine that finished ahead of its journal has not committed the answer yet.
  const status = run.status === "completed" ? run.recordedStatus ?? run.status : run.status
  if (status !== "completed") return yield* ineligible(runId, `its status is ${status}, not completed`)
  if (run.parentRunId !== undefined || (run.roundOrdinal ?? 0) !== 0) {
    return yield* ineligible(runId, "it continues another run, so its own record is not the whole task")
  }
  const plan = run.planId === undefined ? undefined : yield* planOf(control, run)
  if (
    plan === undefined || plan.decision !== "approved" || run.planDigest !== plan.card.digest ||
    run.executionDigest === undefined || run.executionDigest !== plan.card.executionDigest
  ) {
    return yield* ineligible(runId, "its approved plan is missing or is not the one it ran")
  }
  const input = plan.input ?? {}
  if (!isInput(input)) return yield* ineligible(runId, "its input is not a JSON object")
  const events = yield* RunReads.events(control, runId)
  const rendered = events.findLast((event) =>
    event.kind === "control.agent.prompt-rendered" && callScope(event) === undefined
  )
  if (rendered === undefined) return yield* ineligible(runId, "it handed no Markdown task to an agent")
  // The journal redacts credentials and cuts oversized fields, so a recorded
  // argument that differs from the approved input is sensitive or partial.
  if (asRecord(rendered.payload)["arguments"] !== AgentSession.prompt("", input).arguments) {
    return yield* ineligible(runId, "its recorded input was redacted or cut short")
  }
  const settled = events.findLast((event) => /^control\.run\.(?:completed|failed|cancelled)$/.test(event.kind))
  const answer = NodeOutput.find(events, NodeOutput.resultNodeId)
  if (settled?.kind !== "control.run.completed" || typeof answer?.value !== "string" || answer.value.trim() === "") {
    return yield* ineligible(runId, "it committed no answer")
  }
  const found: Evidence = { runId, flowId: run.flowId, executionDigest: run.executionDigest, input }
  return found
})

/**
 * The flow name to suggest when a completed run is worth saving: one of this
 * project's Markdown flows, not already a saved flow, that {@link propose}
 * accepts under this name with no other option. Anything else, including a read
 * that fails with a typed error, is `undefined`, so a suggestion never names a
 * save that would be refused. Cancellation and defects still reach the caller.
 *
 * @category getters
 * @since 1.0.0
 */
export const suggestedName = (
  runId: string,
  root: string
): Effect.Effect<string | undefined, never, Control.Control> =>
  Effect.gen(function*() {
    const run = yield* RunReads.summary(yield* Control.Control, runId)
    if (run === undefined) return undefined
    // Checked on disk first, so a code flow costs no plan or journal read.
    const directory = join(Project.flowsDirectory(root), run.flowId)
    if (!existsSync(join(directory, "flow.mdx")) || existsSync(join(directory, FlowContract.path))) return undefined
    const found = yield* evidence(runId)
    const derived = `${run.flowId.split("/").at(-1)}-saved`
    const name = Init.isValidName(derived) ? derived : "saved-flow"
    yield* compose(found, { name }, root).pipe(
      Effect.provide(Registry.layerProject({ root })),
      Effect.provide(NodeServices.layer)
    )
    return name
  }).pipe(Effect.catch(() => Effect.succeed(undefined)))

/** The run's flow, exactly as it ran. */
const sourceOf = (evidence: Evidence) =>
  Effect.gen(function*() {
    const registry = yield* Registry.Registry
    const descriptor = Option.getOrUndefined(yield* registry.getOption(evidence.flowId))
    if (descriptor === undefined || Descriptor.executionDigest(descriptor) !== evidence.executionDigest) {
      return yield* ineligible(
        evidence.runId,
        `flow ${evidence.flowId} changed since the run. Run it again, then save the new run`
      )
    }
    const body = yield* registry.loadBody(evidence.flowId, evidence.executionDigest)
    if (body._tag !== "Prompt") {
      return yield* ineligible(evidence.runId, `flow ${evidence.flowId} is code, which a data-only flow cannot hold`)
    }
    if (body.inputs !== undefined) {
      return yield* refused(
        "already_parameterized",
        `Flow ${evidence.flowId} already takes ${body.inputs.map(({ name }) => name).join(", ")}. ` +
          "Start it with other input instead."
      )
    }
    return { descriptor, body: body.text.trim() }
  })

/** Refuses private text before any later message can quote it. */
const shareable = (...texts: ReadonlyArray<string>): Effect.Effect<void, CliError.Refused> =>
  SavedFlow.shareable("Run the task again without it, or edit the task with --template.", ...texts)

/** The task the run was given: the flow's instructions, then the run's own input as fixed text. */
const taskOf = (body: string, input: Evidence["input"]): string => {
  const entries = Object.entries(input)
  if (entries.length === 0) return body
  const only = entries.length === 1 ? entries[0]![1] : undefined
  const given = typeof only === "string" ? only : AgentSession.prompt("", input).arguments
  return `${body}\n\n# Task\n\nWhere the instructions above mention arguments, they mean this task.\n\n${given}`
}

/** The run's `args`, when that text was its whole input. */
const onlyArgs = (input: Evidence["input"]): string => {
  const { args, ...others } = input
  return typeof args === "string" && Object.keys(others).length === 0 ? args : ""
}

/** Composes the reviewable template, or takes the operator's edited one. */
const templateOf = (task: string, vary: string, edited: string | undefined): string | CliError.Refused => {
  if (edited !== undefined) {
    return edited.includes(placeholder)
      ? edited.trim()
      : refused(
        "template_without_input",
        `The template never says ${placeholder}, so every run would do the same task.`
      )
  }
  if (task.includes(placeholder)) {
    return refused(
      "already_parameterized",
      `This task already takes ${placeholder}. Start its flow with other args instead.`
    )
  }
  if (!task.includes(vary)) {
    return refused(
      "vary_not_found",
      `The run's task never says ${JSON.stringify(vary)}. Copy --vary from the task text.`
    )
  }
  return `${task.replaceAll(vary, placeholder)}\n\n${SavedFlow.inputNote}`
}

/** The declared list, or a narrower one the operator chose. */
const capabilitiesOf = (
  declared: ReadonlyArray<string>,
  chosen: ReadonlyArray<string>
): ReadonlyArray<string> | CliError.Refused => {
  if (chosen.length === 0) {
    return declared.includes("*")
      ? refused(
        "capabilities_undeclared",
        "The run's flow declares no capabilities, which means all of them. Name what the saved flow needs with --capability."
      )
      : declared
  }
  const held = declared.flatMap((pattern) => Option.toArray(Capability.parsePattern(pattern)))
  for (const pattern of chosen) {
    const wanted = Option.getOrUndefined(Capability.parsePattern(pattern))
    if (pattern === "*" || wanted === undefined || !held.some((granted) => Capability.subsumes(granted, wanted))) {
      return refused(
        "capability_not_held",
        `The run's flow never declared ${JSON.stringify(pattern)}, so a save cannot add it.`
      )
    }
  }
  return [...new Set(chosen)]
}

/** Declarations that change how a run executes and hold no authority of their own. */
const carried = ["model", "effort", "budget", "deadline", "flows", "allowed-tools", "placement", "sandbox"] as const

/** JSON is YAML, so every value is written as data the frontmatter parser cannot misread. */
const frontmatter = (
  descriptor: Descriptor.FlowDescriptor,
  description: string,
  capabilities: ReadonlyArray<string>,
  narrowed: boolean
): string => {
  const kept = narrowed ? carried : [...carried, "effects" as const]
  return [
    "---",
    `description: ${JSON.stringify(description)}`,
    `capabilities: ${JSON.stringify(capabilities)}`,
    ...kept.flatMap((key) =>
      Object.hasOwn(descriptor.frontmatter, key) ? [`${key}: ${JSON.stringify(descriptor.frontmatter[key])}`] : []
    ),
    // A person starts a saved flow. Deleting this line offers it to agents too.
    "disable-model-invocation: true",
    "---"
  ].join("\n")
}

/** The source flow's description, kept within the length discovery accepts uncut. */
const summaryOf = (descriptor: Descriptor.FlowDescriptor): string => {
  const origin = ` (saved from ${descriptor.name})`
  return [...descriptor.description.trim()].slice(0, MarkdownFlow.maximumDescriptionLength - origin.length).join("") +
    origin
}

/** The end of a task, where the run's own input is, for an operator choosing what varies. */
const quoted = (task: string): string =>
  SavedFlow.unshareable(task) !== undefined
    ? "(hidden: it may hold private text)"
    : task.length > maximumQuotedTask
    ? `…${task.slice(-maximumQuotedTask)}`
    : task

/** Everything a proposal holds except its offline check. Every refusal of a request happens here. */
const compose = Effect.fn("RunPromote.compose")(function*(evidence: Evidence, request: Request, root: string) {
  yield* SavedFlow.available(root, request.name)
  const { body, descriptor } = yield* sourceOf(evidence)
  const portable = SavedFlow.relativeTo(root)
  const task = portable(taskOf(body, evidence.input))
  const vary = portable(request.vary ?? onlyArgs(evidence.input)).trim()
  // A default the instructions also say would rewrite them, so a person chooses.
  const ambiguous = request.vary === undefined && task.indexOf(vary) !== task.lastIndexOf(vary)
  if (vary === "" || ambiguous) {
    return yield* refused(
      "vary_required",
      `Say what changes between runs with --vary, using text copied from this task:\n\n${quoted(task)}`
    )
  }
  const example = (request.example ?? SavedFlow.defaultExample).trim()
  yield* shareable(vary, example)
  const template = templateOf(task, vary, request.template === undefined ? undefined : portable(request.template))
  if (template instanceof CliError.Refused) return yield* template
  const chosen = request.capabilities ?? []
  const capabilities = capabilitiesOf(descriptor.capabilities, chosen)
  if (capabilities instanceof CliError.Refused) return yield* capabilities
  if (example === "" || example === vary || SavedFlow.taskFor(template, example).includes(vary)) {
    return yield* refused(
      "input_not_separated",
      `With args ${JSON.stringify(example)} the task still says ${JSON.stringify(vary)}. ` +
        "Remove it from the template, or pass an --example that does not contain it."
    )
  }
  const description = request.description?.trim() || summaryOf(descriptor)
  const header = frontmatter(descriptor, description, capabilities, chosen.length > 0)
  yield* shareable(description, header, template)
  if (Buffer.byteLength(template, "utf8") > SavedFlow.maximumTaskBytes) {
    return yield* refused(
      "task_too_large",
      `The task is over ${SavedFlow.maximumTaskBytes} bytes. Shorten it with --template.`
    )
  }
  const files = SavedFlow.filesOf({
    name: request.name,
    header,
    template,
    vary,
    example,
    source: { flow: evidence.flowId, executionDigest: evidence.executionDigest }
  })
  const composed: Omit<Proposal, "check"> = {
    status: "proposed",
    run: evidence.runId,
    source: evidence.flowId,
    flow: request.name,
    vary,
    capabilities,
    files,
    digest: SavedFlow.digestOf([evidence.runId, request.name], files)
  }
  return composed
})

/**
 * Builds the saved flow a run's evidence supports and checks it offline in an
 * empty project. Writes nothing in this one.
 *
 * A request that names no `vary` uses the run's `args`, if that was its only
 * input and the task says it once. Any other run needs the operator to choose.
 *
 * @category constructors
 * @since 1.0.0
 */
export const propose = Effect.fn("RunPromote.propose")(function*(evidence: Evidence, request: Request, root: string) {
  const composed = yield* compose(evidence, request, root)
  const proposal: Proposal = {
    ...composed,
    check: yield* SavedFlow.rehearse(composed.flow, composed.files, composed.capabilities)
  }
  return proposal
})

/**
 * Writes a reviewed proposal, then rediscovers and checks the flow where it now
 * lives. A digest that names other bytes writes nothing, and a flow that fails
 * its check is removed again. An agent may propose a save; only a person
 * accepts one.
 *
 * @category execution
 * @since 1.0.0
 */
export const accept = Effect.fn("RunPromote.accept")(function*(proposal: Proposal, digest: string, root: string) {
  // Checked at the write itself, so no entry point can skip the person.
  if ((yield* Delegate.Principal) === "agent") return yield* Delegate.personOnly("flow save --digest")
  if (digest !== proposal.digest) {
    return yield* refused(
      "digest_mismatch",
      `The reviewed digest is ${digest}, but this save would write ${proposal.digest}. Nothing was written; review it again.`
    )
  }
  const check = yield* SavedFlow.write(root, proposal.flow, proposal.files)
  const { files, status: _, ...rest } = proposal
  const saved: Saved = {
    ...rest,
    status: "saved",
    check,
    files: files.map((file) => file.path),
    directory: SavedFlow.directoryOf(proposal.flow)
  }
  return saved
})

/**
 * What a person reads before accepting a proposal, every byte it would write
 * included, and after a save.
 *
 * @category rendering
 * @since 1.0.0
 */
export const render = (value: Proposal | Saved): string => {
  const { capabilities, check, digest, flow, run, source, vary } = value
  const facts = [
    `Input         args, in place of ${JSON.stringify(vary)}`,
    `Capabilities  ${capabilities.length === 0 ? "none" : capabilities.join(", ")}`,
    `Source        run ${run} of flow ${source}`,
    `Digest        ${digest}`,
    `Tested        ${check.tested}`,
    `Not tested    ${check.notTested}`
  ]
  const lines = value.status === "proposed"
    ? [
      `Proposed flow ${flow}. Nothing is written until you accept this digest.`,
      "",
      ...facts,
      ...value.files.flatMap((file) => ["", `--- ${file.path}`, file.contents.trimEnd()])
    ]
    : [
      `Saved flow ${flow}. The run's answer, approvals and grants were not copied.`,
      "",
      ...facts,
      ...value.files.map((path) => `Wrote         ${path}`),
      `Undo          delete ${value.directory}`
    ]
  return terminalSafeLines(lines.join("\n"))
}
