/**
 * Shared checks, contract fixtures and file operations for flows saved
 * from a run or a terminal conversation.
 *
 * @since 1.0.0
 */

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as AgentSession from "@smthrs/agent/AgentSession"
import * as Redaction from "@smthrs/journal/Redaction"
import * as Descriptor from "@smthrs/registry/Descriptor"
import * as MarkdownFlow from "@smthrs/registry/MarkdownFlow"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Exit, FileSystem, Option, Result } from "effect"
import { createHash } from "node:crypto"
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import * as CliError from "../CliError.ts"
import * as FlowContract from "../commands/FlowContract.ts"
import * as Init from "../Init.ts"
import * as Unsupported from "../Unsupported.ts"

/**
 * One file a save writes, relative to the project root.
 *
 * @since 1.0.0
 * @category models
 */
export interface File {
  readonly path: string
  readonly contents: string
}

/**
 * Where a saved task says its input goes.
 *
 * @since 1.0.0
 * @category flows
 */
export const placeholder = "[args]"

/**
 * The value the second case renders when the operator names none.
 *
 * @since 1.0.0
 * @category flows
 */
export const defaultExample = "another-value"

/**
 * The most task text one saved flow holds, in bytes.
 *
 * @since 1.0.0
 * @category flows
 */
export const maximumTaskBytes = 64 * 1024

/**
 * Instructions for reading the input at run time.
 *
 * @since 1.0.0
 * @category flows
 */
export const inputNote = "# Input\n\n" +
  `This run's args value replaces ${placeholder} everywhere above. If there is no args value, stop and say so.`

/**
 * Describes a proposal the person can correct.
 *
 * @since 1.0.0
 * @category flows
 */
export const refused = (code: string, message: string): CliError.Refused =>
  new CliError.Refused({ fault: "user", code, message })

/**
 * Text as a pattern that matches exactly it.
 *
 * @since 1.0.0
 * @category flows
 */
export const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Rewrites this project's own absolute paths as project-relative ones.
 *
 * @since 1.0.0
 * @category flows
 */
export const relativeTo = (root: string) => {
  const roots = [...new Set([root, realpathSync(root)])].filter((path) => path.length > 1)
  return (text: string): string =>
    roots.reduce(
      (current, path) =>
        current.replaceAll(`${path}/`, "").replace(new RegExp(`${escaped(path)}(?![\\w.-])`, "g"), "."),
      text
    )
}

const machinePath = /(?:^|[^\w.])(?:\/(?:Users|home|Volumes|private|var\/folders)\/|[A-Za-z]:\\Users\\)\S/

/** Characters a terminal hides or reorders, so the reviewed text would not be the written bytes. */
const hidden = /(?![\n\r\t])[\p{Cc}\u200b\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/u

/**
 * Why a text may not leave this machine in a file a person reviews and shares.
 *
 * @since 1.0.0
 * @category flows
 */
export const unshareable = (text: string): string | undefined =>
  Redaction.redact(text) !== text
    ? "a value shaped like a credential"
    : machinePath.test(text) || text.includes(`${homedir()}/`)
    ? "a path that exists only on this machine"
    : hidden.test(text)
    ? "a hidden control character"
    : undefined

/**
 * Refuses private text before any later message can quote it. `advice` says how to leave it out.
 *
 * @since 1.0.0
 * @category flows
 */
export const shareable = (advice: string, ...texts: ReadonlyArray<string>): Effect.Effect<void, CliError.Refused> => {
  const problem = texts.map(unshareable).find((found) => found !== undefined)
  return problem === undefined
    ? Effect.void
    : Effect.fail(refused("private_text", `The saved flow would hold ${problem}. ${advice}`))
}

/**
 * Returns the project-relative folder for a saved flow.
 *
 * @since 1.0.0
 * @category flows
 */
export const directoryOf = (name: string): string => `${Descriptor.projectFlowsDirectory}/${name}`

/**
 * One named input of a saved flow: the text it replaces, which is its default,
 * and the new text the offline check gives it.
 *
 * @since 1.0.0
 * @category models
 */
export interface Input extends Descriptor.PromptInput {
  readonly example: string
}

/**
 * What a saved flow varies: one `args` text, or with `inputs`, each of them by name.
 *
 * @since 1.0.0
 * @category models
 */
export interface Varied {
  readonly template: string
  readonly vary: string
  readonly example: string
  readonly inputs?: ReadonlyArray<Input> | undefined
}

/**
 * The exact task a saved template hands an agent for one input.
 *
 * @since 1.0.0
 * @category flows
 */
export const taskFor = (template: string, args: string): string => AgentSession.prompt(template, { args }).text

/** What the flow file declares: each input without its example. */
const declaredOf = (inputs: ReadonlyArray<Input>): ReadonlyArray<Descriptor.PromptInput> =>
  inputs.map(({ default: usual, name }) => ({ name, default: usual }))

/**
 * The inputs an offline check gives a saved flow and the exact task each must
 * produce. The last one changes everything that varies. With several inputs,
 * another changes only the first, so the others must have their defaults.
 *
 * @since 1.0.0
 * @category flows
 */
export const casesOf = ({ example, inputs, template, vary }: Varied): FlowContract.Contract["cases"] => {
  if (inputs === undefined) {
    return [
      { name: "original", input: { args: vary }, task: taskFor(template, vary), absent: [] },
      { name: "changed", input: { args: example }, task: taskFor(template, example), absent: [vary] }
    ]
  }
  const body = new Descriptor.FlowBodyPrompt({ text: template, baseDirectory: "", inputs: declaredOf(inputs) })
  const caseOf = (name: string, given: ReadonlyArray<readonly [string, string]>, absent: ReadonlyArray<string>) => {
    const input = { args: MarkdownFlow.writeArgs(Object.fromEntries(given)) }
    return { name, input, task: Result.getOrThrow(AgentSession.promptBody(body, input)).text, absent }
  }
  const changed = inputs.map((input) => [input.name, input.example] as const)
  return [
    caseOf("original", inputs.map((input) => [input.name, input.default] as const), []),
    ...(inputs.length === 1 ? [] : [caseOf("defaults", changed.slice(0, 1), [])]),
    caseOf("changed", changed, inputs.map((input) => input.default))
  ]
}

/**
 * The two files of a saved flow, the contract first, so discovery never sees a flow without one.
 *
 * @since 1.0.0
 * @category flows
 */
export const filesOf = (
  saved: Varied & {
    readonly name: string
    readonly header: string
    readonly source: FlowContract.Contract["source"]
  }
): ReadonlyArray<File> => {
  const { header, name, source, template } = saved
  const cases = casesOf(saved)
  const contract: FlowContract.Contract = {
    format: "smithers/flow-contract/v1",
    input: cases[0]!.input,
    source,
    cases
  }
  return [
    { path: `${directoryOf(name)}/${FlowContract.path}`, contents: `${JSON.stringify(contract, null, 2)}\n` },
    { path: `${directoryOf(name)}/flow.mdx`, contents: `${header}\n\n${template}\n` }
  ]
}

/**
 * SHA-256 over what a save came from, where it goes, and every file's path and bytes.
 *
 * @since 1.0.0
 * @category flows
 */
export const digestOf = (identity: ReadonlyArray<string>, files: ReadonlyArray<File>): string =>
  createHash("sha256").update(JSON.stringify([...identity, files.map((file) => [file.path, file.contents])]))
    .digest("hex")

const statIfPresent = (path: string) => {
  try {
    return lstatSync(path)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw cause
  }
}

const taken = (name: string) =>
  refused("flow_exists", `A flow named ${name} already exists. Nothing was changed; choose another --name.`)

/**
 * Refuses a name no new flow can take in this project.
 *
 * @since 1.0.0
 * @category flows
 */
export const available = (root: string, name: string) =>
  Effect.gen(function*() {
    const problem = Init.nameProblem(name)
    if (problem !== undefined) return yield* new CliError.UsageError({ message: problem })
    const registry = yield* Registry.Registry
    if (Unsupported.isReservedFlow(name) || Option.isSome(yield* registry.getOption(name))) return yield* taken(name)
    const blocked = obstacle(root, directoryOf(name), () => taken(name))
    if (blocked !== undefined) return yield* blocked
  })

/**
 * Discovers exactly these files in an empty project and runs their contract.
 *
 * @since 1.0.0
 * @category flows
 */
export const rehearse = (
  name: string,
  files: ReadonlyArray<File>,
  capabilities: ReadonlyArray<string>,
  inputs: ReadonlyArray<Input> = []
) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "smithers-flow-save-" }))
    for (const file of files) {
      yield* fs.makeDirectory(dirname(join(root, file.path)), { recursive: true })
      yield* fs.writeFileString(join(root, file.path), file.contents)
    }
    return yield* Effect.gen(function*() {
      const registry = yield* Registry.Registry
      const [warning] = yield* registry.warnings()
      const descriptor = Option.getOrUndefined(yield* registry.getOption(name))
      if (
        warning !== undefined || descriptor === undefined || descriptor.modelInvocable ||
        JSON.stringify(descriptor.capabilities) !== JSON.stringify(capabilities) ||
        JSON.stringify(MarkdownFlow.inputsOf(descriptor)) !== JSON.stringify(declaredOf(inputs))
      ) {
        return yield* new CliError.Refused({
          fault: "bug",
          code: "saved_flow_unreadable",
          message: `The composed flow does not read back as written${warning === undefined ? "" : `: ${warning.code}`}.`
        })
      }
      return yield* FlowContract.check(name)
    }).pipe(Effect.provide(Registry.layerProject({ root })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/**
 * Why a new directory cannot be created here, if it cannot: a parent is a link
 * or a file, or something already has its name.
 *
 * @since 1.0.0
 * @category flows
 */
export const obstacle = (
  root: string,
  directory: string,
  taken: () => CliError.Refused
): CliError.Refused | undefined => {
  const parents = dirname(directory).split("/")
  for (const [index] of parents.entries()) {
    const path = join(root, ...parents.slice(0, index + 1))
    const stat = statIfPresent(path)
    if (stat === undefined) return undefined
    if (!stat.isDirectory()) {
      return refused("unsafe_flow_path", `${path} must be a real directory, not a link or a file.`)
    }
  }
  return statIfPresent(join(root, directory)) === undefined ? undefined : taken()
}

/**
 * Creates a new directory with these files in it, or changes nothing, and
 * returns what takes it back. The directory is claimed exclusively, no file is
 * replaced and no link is followed. Files are written in order, so a reader
 * that looks for the last one never sees half of them.
 *
 * @since 1.0.0
 * @category flows
 */
export const publish = (
  root: string,
  directory: string,
  files: ReadonlyArray<File>,
  taken: () => CliError.Refused
): () => void => {
  const undo: Array<() => void> = []
  const remove = () => {
    for (const step of undo.splice(0).reverse()) step()
  }
  const create = (path: string) => {
    mkdirSync(path)
    undo.push(() => rmdirSync(path))
  }
  try {
    const blocked = obstacle(root, directory, taken)
    if (blocked !== undefined) throw blocked
    const parents = dirname(directory).split("/")
    for (const [index] of parents.entries()) {
      const path = join(root, ...parents.slice(0, index + 1))
      if (statIfPresent(path) === undefined) create(path)
    }
    const claimed = join(root, directory)
    create(claimed)
    if (realpathSync(claimed) !== join(realpathSync(root), directory)) {
      throw refused("unsafe_flow_path", `${dirname(claimed)} leads outside ${root}.`)
    }
    for (const folder of new Set(files.map((file) => dirname(join(root, file.path))))) {
      if (folder !== claimed) create(folder)
    }
    for (const file of files) {
      const path = join(root, file.path)
      writeFileSync(path, file.contents, { encoding: "utf8", flag: "wx" })
      undo.push(() => unlinkSync(path))
    }
    return remove
  } catch (cause) {
    remove()
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") throw taken()
    throw cause
  }
}

/**
 * A refusal as it is, or a file operation's failure with its system code in place of `%`.
 *
 * @since 1.0.0
 * @category flows
 */
export const infra = (code: string, message: string, cause: unknown): CliError.Refused =>
  cause instanceof CliError.Refused
    ? cause
    : new CliError.Refused({
      fault: "infra",
      code,
      message: message.replace("%", (cause as NodeJS.ErrnoException).code ?? "unknown")
    })

/**
 * Writes the files, then rediscovers and checks the flow where it now lives. A flow that fails is removed again.
 *
 * @since 1.0.0
 * @category flows
 */
export const write = Effect.fn("SavedFlow.write")(function*(root: string, name: string, files: ReadonlyArray<File>) {
  const registry = yield* Registry.Registry
  const remove = yield* Effect.try({
    try: () => publish(root, directoryOf(name), files, () => taken(name)),
    catch: (cause) => infra("flow_not_written", "The flow could not be written (%). Nothing was kept.", cause)
  })
  return yield* registry.refresh().pipe(
    Effect.andThen(FlowContract.check(name)),
    Effect.onExit((exit) => Exit.isSuccess(exit) ? Effect.void : Effect.sync(remove))
  )
})

/** Whether the flow's directory holds exactly these files, byte for byte, and no link leads out of the project. */
const intact = (root: string, name: string, files: ReadonlyArray<File>): boolean => {
  const paths = files.map((file) => join(root, file.path))
  const folders = [...new Set(paths.map((path) => dirname(path)))]
  try {
    return realpathSync(join(root, directoryOf(name))) === join(realpathSync(root), directoryOf(name)) &&
      folders.every((folder) => {
        const expected = new Set(
          [...paths, ...folders].filter((path) => dirname(path) === folder).map((path) => basename(path))
        )
        const found = readdirSync(folder)
        return lstatSync(folder).isDirectory() && found.length === expected.size &&
          found.every((entry) => expected.has(entry))
      }) &&
      files.every((file, index) =>
        lstatSync(paths[index]!).isFile() && readFileSync(paths[index]!).equals(Buffer.from(file.contents, "utf8"))
      )
  } catch (cause) {
    const { code } = cause as NodeJS.ErrnoException
    if (code === "ENOENT" || code === "ENOTDIR") return false
    throw cause
  }
}

/**
 * Takes a save back. A flow edited, extended or removed since is left as it is.
 *
 * @since 1.0.0
 * @category flows
 */
export const remove = (root: string, name: string, files: ReadonlyArray<File>): Effect.Effect<void, CliError.Refused> =>
  Effect.try({
    try: () => {
      if (!intact(root, name, files)) {
        throw refused(
          "flow_changed",
          `Flow ${name} changed after it was saved, so nothing was removed. Delete ${directoryOf(name)} yourself.`
        )
      }
      const paths = files.map((file) => join(root, file.path))
      // `flow.mdx` is last in `files`: without it, discovery no longer finds the flow.
      for (const path of [...paths].reverse()) unlinkSync(path)
      const folders = [...new Set(paths.map((path) => dirname(path)))]
      for (const folder of folders.sort((a, b) => b.length - a.length)) rmdirSync(folder)
    },
    catch: (cause) => infra("flow_not_removed", "The flow could not be removed (%).", cause)
  })
