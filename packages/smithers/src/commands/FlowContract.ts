/**
 * The offline contract a saved Markdown flow carries, and the check that runs it.
 *
 * A saved flow holds no executable test. Its assertions are data in
 * `fixtures/contract.json`: at least two inputs, and the exact task text the
 * flow must hand an agent for each. {@link check} discovers the flow in the
 * project's registry, runs its verified bytes on the flow engine with an
 * offline delegate in place of the agent, and compares what that delegate was
 * handed. No model is called, so a pass says nothing about a model's answer.
 *
 * @since 1.0.0
 */

import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as AgentSession from "@smthrs/agent/AgentSession"
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, FlowRuntime } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Descriptor from "@smthrs/registry/Descriptor"
import * as Executable from "@smthrs/registry/Executable"
import * as MarkdownFlow from "@smthrs/registry/MarkdownFlow"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Layer, Option, Result, Schema } from "effect"
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import * as CliError from "../CliError.ts"
import { terminalSafeLines } from "../internal/Failure.ts"

/**
 * The contract's path inside a saved flow's directory.
 *
 * @category constants
 * @since 1.0.0
 */
export const path = "fixtures/contract.json"

/**
 * The largest contract this command reads, in bytes.
 *
 * @category constants
 * @since 1.0.0
 */
export const maximumBytes = 1024 * 1024

/**
 * One input and what the flow must hand an agent for it.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Case = Schema.Struct({
  name: Schema.NonEmptyString,
  input: MarkdownFlow.Input,
  /** The complete task text, compared byte for byte. */
  task: Schema.NonEmptyString,
  /** Text from another case that must not survive into this one. */
  absent: Schema.Array(Schema.NonEmptyString)
})

/**
 * A saved flow's offline contract.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Contract = Schema.Struct({
  format: Schema.Literal("smithers/flow-contract/v1"),
  /** The first case's input, where pack commands look for an example. */
  input: MarkdownFlow.Input,
  /** The flow whose completed run this one was saved from, or the conversation that gave its instructions. */
  source: Schema.Union([
    Schema.Struct({ flow: Schema.NonEmptyString, executionDigest: Schema.NonEmptyString }),
    Schema.Struct({ conversation: Schema.NonEmptyString })
  ]),
  cases: Schema.Array(Case)
})

/**
 * A saved flow's offline contract.
 *
 * @category models
 * @since 1.0.0
 */
export type Contract = typeof Contract.Type

/**
 * What an offline check established, and what it did not.
 *
 * @category models
 * @since 1.0.0
 */
export interface Report {
  readonly flow: string
  /** The executable identity of the exact flow that was checked. */
  readonly executionDigest: string
  readonly passed: true
  readonly cases: ReadonlyArray<{ readonly name: string; readonly args: string }>
  /** The named inputs the flow declares, with their defaults. Absent when it takes one `args` text. */
  readonly inputs?: ReadonlyArray<Descriptor.PromptInput>
  readonly tested: string
  readonly notTested: string
}

const refused = (code: string, message: string): CliError.Refused =>
  new CliError.Refused({ fault: "user", code, message })

const unique = (values: ReadonlyArray<string>): boolean => new Set(values).size === values.length

/** Whether a task holds what its args give: that text, or each named input's text. */
const says = (task: string, args: string): boolean => {
  const named = Object.values(MarkdownFlow.readArgs(args) ?? {})
  return task.includes(args) || (named.length > 0 && named.every((text) => text.trim() !== "" && task.includes(text)))
}

/** Why a well-formed contract would prove nothing, or `undefined` when it can fail. */
const vacuous = ({ cases, input }: Contract): string | undefined => {
  if (cases.length < 2) return "it needs at least two cases"
  if (!unique(cases.map((entry) => entry.name))) return "two cases share a name"
  if (!unique(cases.map((entry) => entry.input.args))) return "two cases use the same args"
  if (!unique(cases.map((entry) => entry.task))) return "two cases expect the same task"
  if (input.args !== cases[0]!.input.args) return "its example input is not the first case's"
  for (const { absent, input: { args }, name, task } of cases) {
    if (args.trim() === "") return `case ${name} has empty args`
    if (!says(task, args)) return `case ${name} expects a task without its args`
    if (absent.some((text) => task.includes(text))) return `case ${name} expects text it also forbids`
  }
  return undefined
}

const decodeContract = Schema.decodeUnknownOption(Schema.fromJsonString(Contract), { onExcessProperty: "error" })

/**
 * Decodes a contract, refusing one whose expectations could not fail.
 *
 * @category constructors
 * @since 1.0.0
 */
export const decode = (text: string): Effect.Effect<Contract, CliError.Refused> =>
  Effect.suspend(() => {
    const contract = Option.getOrUndefined(decodeContract(text))
    const problem = contract === undefined ? "it does not match smithers/flow-contract/v1" : vacuous(contract)
    return problem === undefined
      ? Effect.succeed(contract!)
      : Effect.fail(refused("flow_contract_invalid", `${path} cannot be checked: ${problem}.`))
  })

/** Reads a flow's contract without following a link at the file itself. */
const read = (descriptor: Descriptor.FlowDescriptor): Effect.Effect<string, CliError.Refused> => {
  const unreadable = refused(
    "flow_contract_unreadable",
    `The ${path} of flow ${descriptor.name} is not a readable regular file.`
  )
  return Effect.try({
    try: () => {
      const handle = openSync(join(dirname(descriptor.path), path), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const info = fstatSync(handle)
        if (!info.isFile() || info.size > maximumBytes) throw unreadable
        return readFileSync(handle, "utf8")
      } finally {
        closeSync(handle)
      }
    },
    catch: (cause) =>
      (cause as NodeJS.ErrnoException).code === "ENOENT"
        ? refused(
          "flow_contract_missing",
          `Flow ${descriptor.name} has no ${path}. smthrs flow save writes one beside the flow.`
        )
        : unreadable
  })
}

const implementationVersion = "flow-contract/v1"

/** The one step of an offline run: the task an agent run of the same bytes is admitted with. */
const Render = Action.make("flow-contract/Render", {
  implementationVersion,
  payload: { flow: Schema.String, executionDigest: Schema.String, input: Schema.Json },
  success: Schema.String
})

const renderLayer = Layer.unwrap(Effect.map(Registry.Registry, (registry) =>
  Render.toLayer(
    ({ executionDigest, flow, input }) =>
      registry.loadBody(flow, executionDigest).pipe(
        // Input the flow would refuse has no task, so the case shows why instead.
        Effect.map((body) =>
          body._tag === "Prompt"
            ? Result.match(AgentSession.promptBody(body, input), {
              onFailure: (problem) => problem,
              onSuccess: ({ text }) => text
            })
            : ""
        ),
        Effect.orDie
      ),
    { implementationVersion }
  )))

/**
 * Runs one discovered Markdown flow on the in-memory flow engine and returns
 * the task its agent would be handed for each input. The agent delegate is
 * replaced, so nothing the flow requests is granted or executed.
 */
const render = (descriptor: Descriptor.FlowDescriptor, executionDigest: string, inputs: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const offline = Flow.make(yield* Executable.delegateOf(descriptor), {
      payload: Executable.Invocation,
      success: Schema.String,
      body: Node.capture(
        { action: Render.name, implementationVersion, executionDigest },
        (invocation: Executable.Invocation) =>
          Render.call({ flow: invocation.flow, executionDigest, input: invocation.input })
      )
    })
    const executable = yield* Executable.fromDescriptor(descriptor, { delegates: [offline] })
    return yield* Effect.gen(function*() {
      const runtime = yield* FlowRuntime.FlowRuntime
      return yield* Effect.forEach(
        inputs,
        (args, index) =>
          runtime.execute(executable.flow, { payload: { input: { args } }, executionId: `flow-contract/${index}` })
      )
    }).pipe(
      Effect.provide(
        Layer.mergeAll(executable.layer, renderLayer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(FlowEngine.layerMemory, Action.layerImplementations, NodeCrypto.layer)
          )
        )
      )
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const clip = (line: string | undefined): string =>
  line === undefined ? "the end of the task" : JSON.stringify(line.length > 160 ? `${line.slice(0, 160)}…` : line)

/** The first line where two tasks part, so a person can repair the flow or its contract. */
const difference = (expected: string, actual: string): string => {
  const [wanted, got] = [expected.split("\n"), actual.split("\n")]
  const line = wanted.findIndex((text, index) => text !== got[index])
  const at = line === -1 ? wanted.length : line
  return `line ${at + 1} should be ${clip(wanted[at])} but is ${clip(got[at])}`
}

/**
 * Checks one discovered flow against its contract, offline.
 *
 * Fails with `flow_contract_failed` naming the first case whose task differs
 * from the recorded one.
 *
 * @category execution
 * @since 1.0.0
 */
export const check = Effect.fn("FlowContract.check")(function*(flow: string) {
  const registry = yield* Registry.Registry
  const descriptor = Option.getOrUndefined(yield* registry.getOption(flow))
  if (descriptor === undefined) return yield* refused("flow_not_found", `Unknown flow ${flow}`)
  const executionDigest = Descriptor.executionDigest(descriptor)
  if (descriptor.body._tag !== "Markdown" || executionDigest === undefined) {
    return yield* refused("flow_not_markdown", `Flow ${flow} is not a Markdown flow, so it has no task text to check.`)
  }
  const { cases, input, source } = yield* decode(yield* read(descriptor))
  const inputs = MarkdownFlow.inputsOf(descriptor)
  // A conversation's original case supplies every named value explicitly.
  // Check their defaults too, including the first value that every case sets.
  if ("conversation" in source && inputs.length > 0) {
    const original = MarkdownFlow.readArgs(input.args)
    if (
      original === undefined || Object.keys(original).length !== inputs.length ||
      inputs.some(({ name, default: value }) => original[name] !== value)
    ) {
      return yield* refused(
        "flow_contract_failed",
        `The defaults of flow ${flow} differ from the original input. Repair the flow, or review ${path}.`
      )
    }
  }
  const tasks = yield* render(descriptor, executionDigest, cases.map((entry) => entry.input.args))
  for (const [index, { name, task }] of cases.entries()) {
    const actual = String(tasks[index])
    if (actual !== task) {
      return yield* refused(
        "flow_contract_failed",
        `Case ${name} of flow ${flow} failed: ${difference(task, actual)}. Repair the flow, or review ${path}.`
      )
    }
  }
  const report: Report = {
    flow,
    executionDigest,
    passed: true,
    cases: cases.map(({ input, name }) => ({ name, args: input.args })),
    ...(inputs.length === 0 ? {} : { inputs }),
    tested: "The exact task text this flow hands an agent for each recorded input.",
    notTested: "A model's answer. No model was called."
  }
  return report
})

/**
 * What a person reads after a passing check: each input, and what a pass means.
 *
 * @category rendering
 * @since 1.0.0
 */
export const describe = (report: Report): string =>
  terminalSafeLines(
    [
      `Flow ${report.flow} passed ${report.cases.length} offline cases.`,
      "",
      // Named inputs are already quoted text by name.
      ...report.cases.map(({ args, name }) => `  ${name}  args ${report.inputs === undefined ? clip(args) : args}`),
      "",
      ...(report.inputs ?? []).map(({ default: usual, name }) => `Input         ${name}, ${clip(usual)} when left out`),
      `Tested        ${report.tested}`,
      `Not tested    ${report.notTested}`
    ].join("\n")
  )
