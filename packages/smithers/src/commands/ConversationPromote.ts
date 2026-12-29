/**
 * Turns instructions a person typed in a terminal conversation, or keeps
 * typing in Claude Code or Codex, into a draft Markdown flow.
 *
 * A conversation file is the record `smthrs code` and `smthrs tui` keep, with
 * credentials already redacted. {@link load} reads only which instructions a
 * person typed and whether each one's turn finished; answers, tool and shell
 * output, files and approvals are never read into a result. From the prompt
 * history of Claude Code or Codex it reads the instructions repeated across
 * conversations. {@link propose}
 * builds the flow and its offline contract from the instructions the person
 * chose and writes nothing. {@link accept} writes the same bytes to the same
 * folder, and only when a person names their digest.
 *
 * The flow is a draft: the conversation ran, the flow never has. It holds no
 * grant, so every later run plans and is approved on its own. It names a model
 * only when the person does; otherwise each run chooses one.
 *
 * @since 1.0.0
 */

import * as MarkdownFlow from "@smthrs/registry/MarkdownFlow"
import { Effect, Option, Schema } from "effect"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { basename, dirname } from "node:path"
import * as CliError from "../CliError.ts"
import * as Delegate from "../Delegate.ts"
import { terminalSafeLines } from "../internal/Failure.ts"
import * as PromptHistory from "../internal/PromptHistory.ts"
import * as SavedFlow from "../internal/SavedFlow.ts"
import * as Providers from "../Providers.ts"
import * as FlowContract from "./FlowContract.ts"

const { refused } = SavedFlow

/**
 * What a drafted flow may do. The conversation's own permissions are never
 * inherited, so a person chooses.
 *
 * @category constants
 * @since 1.0.0
 */
export const access = {
  read: ["fs:read:**"],
  edit: ["fs:read:**", "fs:write:**"],
  run: ["fs:read:**", "fs:write:**", "proc:spawn:*"]
} as const satisfies Readonly<Record<string, ReadonlyArray<string>>>

/**
 * A choice of {@link access}.
 *
 * @category models
 * @since 1.0.0
 */
export type Access = keyof typeof access

/**
 * Why an instruction is not offered, as the end of "Instruction 2 …".
 *
 * @category constants
 * @since 1.0.0
 */
export const exclusions = {
  not_typed: "was not typed by a person",
  not_finished: "did not finish",
  not_checked: "finished with an answer nothing checked",
  redacted: "held a credential",
  private: "holds a credential, a path outside this project or a hidden character",
  has_input: `already says ${SavedFlow.placeholder}`
} as const

/**
 * A key of {@link exclusions}.
 *
 * @category models
 * @since 1.0.0
 */
export type Exclusion = keyof typeof exclusions

/**
 * One instruction a person typed. `number` counts every instruction the file
 * records, so it stays the same as the conversation grows. In a prompt history
 * it is the line where the instruction first appears.
 *
 * @category models
 * @since 1.0.0
 */
export interface Instruction {
  readonly number: number
  readonly text: string
  /**
   * An older version kept this prompt without saying who sent it, so a button or
   * an agent may have. A person may still choose it; nothing chooses it for them.
   */
  readonly unverified?: true
  /** How often a prompt history repeats it. Absent for an instruction of one conversation. */
  readonly repeat?: Repeat
  /** The word that changed between those uses, and the last other word used in its place. */
  readonly varies?: { readonly vary: string; readonly example: string }
}

/**
 * How often an instruction was repeated across conversations.
 *
 * @category models
 * @since 1.0.0
 */
export interface Repeat {
  readonly uses: number
  readonly conversations: number
  /** Distinct UTC days. */
  readonly days: number
  readonly lastUsed: string
}

/**
 * The instructions of one conversation, and why the others are not offered.
 *
 * @category models
 * @since 1.0.0
 */
export interface Conversation {
  readonly status: "listed"
  readonly id: string
  readonly instructions: ReadonlyArray<Instruction>
  readonly excluded: ReadonlyArray<{ readonly number: number; readonly reason: Exclusion }>
}

/**
 * Text in the chosen instructions that changes between runs.
 *
 * @category models
 * @since 1.0.0
 */
export interface Varying {
  readonly vary: string
  /** The new text the offline check puts in its place. */
  readonly example?: string | undefined
}

/**
 * What the person asks the drafted flow to be. Its `vary` alone becomes the
 * `args` input.
 *
 * Without `vary` the instructions stay exactly as they were said, and a run may
 * add its own under the input `note`.
 *
 * With `also` or `names`, every changing text becomes a named input instead. A
 * run puts each one's new text where the old text was, and an input the run
 * leaves out keeps the old text.
 *
 * @category models
 * @since 1.0.0
 */
export interface Request extends Omit<Varying, "vary"> {
  readonly name: string
  readonly vary?: string | undefined
  /** Numbers of {@link Conversation.instructions}, kept in conversation order. */
  readonly instructions: ReadonlyArray<number>
  readonly also?: ReadonlyArray<Varying> | undefined
  /** The inputs' names, `vary` first. Without them, each is named after the text it replaces. */
  readonly names?: ReadonlyArray<string> | undefined
  readonly access: Access
  readonly description?: string | undefined
  /** The `provider:model` every run uses. Without it, each run chooses one. */
  readonly model?: string | undefined
}

/**
 * A complete drafted flow, checked offline and not yet written.
 *
 * @category models
 * @since 1.0.0
 */
export interface Proposal {
  readonly status: "proposed"
  readonly conversation: string
  readonly instructions: ReadonlyArray<number>
  readonly flow: string
  readonly vary: string
  readonly example: string
  /** Every named input, `vary` first. Absent when the flow takes one `args` text. */
  readonly inputs?: ReadonlyArray<SavedFlow.Input>
  /** The exact task the flow hands an agent when everything that varies has its example. */
  readonly changed: string
  /** The model the flow names, when the person chose one. */
  readonly model?: string | undefined
  readonly capabilities: ReadonlyArray<string>
  readonly files: ReadonlyArray<SavedFlow.File>
  /** SHA-256 over the conversation, the project folder, the flow name and every file's path and bytes. */
  readonly digest: string
  readonly check: FlowContract.Report
}

/**
 * A drafted flow, rediscovered and checked where it was written.
 *
 * @category models
 * @since 1.0.0
 */
export interface Saved extends Omit<Proposal, "status" | "files" | "changed"> {
  readonly status: "saved"
  readonly files: ReadonlyArray<string>
  /** The directory whose removal undoes the save. */
  readonly directory: string
}

const Session = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.NonEmptyString,
  cwd: Schema.NonEmptyString
})

/** Work an agent or a person started beside the chat. An absent `by` means an agent. */
const Work = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  by: Schema.optional(Schema.String),
  /** Done, but no judge could check the answer. */
  unchecked: Schema.optional(Schema.Boolean)
})

/** The only records read, by `type`. Anything else in the file is skipped unread. */
const records = {
  user: Schema.Struct({
    type: Schema.Literal("user"),
    text: Schema.String,
    steered: Schema.optional(Schema.Boolean),
    /** `user` when a person sent the prompt, else what did, such as an agent's button. Older files leave it out. */
    by: Schema.optional(Schema.String)
  }),
  outcome: Schema.Struct({
    type: Schema.Literal("outcome"),
    prompt: Schema.String,
    outcome: Schema.Struct({ _tag: Schema.String, unchecked: Schema.optional(Schema.Boolean) })
  }),
  tab: Schema.Struct({ type: Schema.Literal("tab"), tab: Work }),
  flow: Schema.Struct({ type: Schema.Literal("flow"), run: Work })
}
type Read = (typeof records)[keyof typeof records]["Type"]
const decodeRecord = Schema.decodeUnknownOption(
  Schema.Union([records.user, records.outcome, records.tab, records.flow])
)
const decodeSession = Schema.decodeUnknownOption(Session)

const kindOf = (value: unknown): unknown =>
  typeof value === "object" && value !== null ? (value as { readonly type?: unknown }).type : undefined

interface Said {
  readonly number: number
  readonly text: string
  readonly by: string | undefined
  readonly steered: boolean
}

/** A prompt, the messages sent while it ran, the work its agent started, and how it settled. */
interface Turn {
  readonly said: Array<Said>
  /** Agent-started work first seen in this turn, by the best state it ever reached. */
  readonly work: Map<string, "unfinished" | "unchecked" | "checked">
  settled?: Extract<Read, { readonly type: "outcome" }>
}

const turnsOf = (entries: ReadonlyArray<Read>): ReadonlyArray<Turn> => {
  const turns: Array<Turn> = []
  const owners = new Map<string, Turn | undefined>()
  let number = 0
  let open: Turn | undefined
  for (const entry of entries) {
    switch (entry.type) {
      case "user": {
        const steered = entry.steered === true
        if (!steered || open === undefined) {
          open = { said: [], work: new Map() }
          turns.push(open)
        }
        open.said.push({ number: ++number, text: entry.text, by: entry.by, steered })
        break
      }
      case "outcome":
        if (open !== undefined) open.settled = entry
        open = undefined
        break
      default: {
        const work = entry.type === "tab" ? entry.tab : entry.run
        const key = `${entry.type}:${work.id}`
        if (!owners.has(key)) owners.set(key, work.by === "user" ? undefined : open)
        const owner = owners.get(key)
        const best = owner?.work.get(key) ?? "unfinished"
        const now = work.status !== "done" ? "unfinished" : work.unchecked === true ? "unchecked" : "checked"
        owner?.work.set(key, best === "unfinished" || now === "checked" ? now : best)
      }
    }
  }
  return turns
}

/**
 * The messages a settled turn was given: its prompt, then each message that
 * reached it, joined by blank lines. One that arrived too late is recorded here
 * and again as the prompt of the next turn, where it counts.
 */
const delivered = ({ said, settled }: Turn): ReadonlyArray<Said> => {
  if (settled === undefined) return said
  let rest = settled.prompt
  return said.filter(({ steered, text }, index) => {
    const given = index === 0 ? text : `\n\n${text}`
    if (rest.startsWith(given)) {
      rest = rest.slice(given.length)
      return true
    }
    return !steered
  })
}

const portableText = (portable: (text: string) => string, text: string): string =>
  portable(text.replace(/\r\n?/g, "\n")).trim()

/**
 * Where an absolute path starts, and its first two names. A slash inside a URL,
 * a relative path, a glob or a `//package` label starts none.
 */
const absolutePath = /(?:(?<![\w.~*)}\]/])|(?<=\bfile:\/\/[^\s/]*))\/(?=([^\s/]+)\/([^\s/"'`,:;()<>|]*[\p{L}\p{N}]))/gu
const windowsPath = /(?<!\w)[A-Za-z]:\\\w/
/** Top folders of a Unix disk that no web address is likely to start with. */
const diskFolder = /^\/(?:etc|mnt|opt|root|srv|tmp|usr|var)\//
/** Paths that mean the same on every Unix machine, so sharing them reveals nothing. */
const everywhere = /^\/(?:bin\/(?:ba)?sh|dev\/(?:null|std(?:in|out|err)|tty)|usr\/bin)$/

/**
 * Whether a text names a file outside the project. `/users/42` may be an address
 * on the project's own site, so any other path counts only if this machine has it.
 */
const leavesProject = (text: string): boolean =>
  windowsPath.test(text) ||
  [...text.matchAll(absolutePath)].some(([, folder, name]) => {
    const path = `/${folder}/${name}`
    return !everywhere.test(path) && (diskFolder.test(path) || existsSync(path))
  })

/** Refuses text a drafted flow may not hold. A flow saved from a completed run keeps its own, looser rule. */
const shareable = (...texts: ReadonlyArray<string>): Effect.Effect<void, CliError.Refused> =>
  Effect.andThen(
    SavedFlow.shareable(choose, ...texts),
    texts.some(leavesProject)
      ? Effect.fail(refused("private_text", `The saved flow would hold a path outside this project. ${choose}`))
      : Effect.void
  )

/** Why a flow cannot hold a text, or `undefined`. */
const unusable = (text: string): Exclusion | undefined =>
  // Every placeholder the redaction rules write starts this way.
  text.includes("[REDACTED")
    ? "redacted"
    : SavedFlow.unshareable(text) !== undefined || leavesProject(text)
    ? "private"
    : /\[args[\].]/.test(text)
    ? "has_input"
    : undefined

/** Why an instruction cannot be offered, or `undefined`. */
const exclusionOf = (turn: Turn, { by, text }: Said, shown: string): Exclusion | undefined =>
  by !== undefined && by !== "user"
    ? "not_typed"
    : turn.settled?.outcome._tag !== "done" || [...turn.work.values()].includes("unfinished")
    ? "not_finished"
    : turn.settled.outcome.unchecked === true || [...turn.work.values()].includes("unchecked")
    ? "not_checked"
    : !turn.settled.prompt.includes(text)
    ? "redacted"
    : unusable(shown)

const damaged = (line: number) =>
  refused("conversation_damaged", `The conversation file is damaged at line ${line}, so nothing in it was used.`)

/** The header and the records this module reads. Only a torn last line, from a crash mid-write, is dropped. */
const parse = (text: string) =>
  Effect.gen(function*() {
    const lines = text.split("\n")
    const last = lines.findLastIndex((line) => line.trim() !== "")
    let session: typeof Session.Type | undefined
    const entries: Array<Read> = []
    for (const [index, line] of lines.entries()) {
      if (line.trim() === "") continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        if (index === last) break
        return yield* damaged(index + 1)
      }
      const kind = kindOf(value)
      if (session === undefined) {
        session = kind === "session" ? Option.getOrUndefined(decodeSession(value)) : undefined
        if (session === undefined) {
          return yield* refused("conversation_unreadable", "That file is not a conversation this version can read.")
        }
        continue
      }
      if (typeof kind !== "string" || !Object.hasOwn(records, kind)) continue
      const entry = Option.getOrUndefined(decodeRecord(value))
      if (entry === undefined) return yield* damaged(index + 1)
      entries.push(entry)
    }
    if (session === undefined) return yield* refused("conversation_unreadable", "That conversation is empty.")
    return { session, entries }
  })

/** The most repeated instructions a prompt history offers. */
const maximumRepeats = 50

/**
 * The instructions a prompt history repeats. It records neither who sent a
 * prompt nor how its turn ended, so each one waits for the person to choose it.
 */
const repeatedIn = (
  text: string,
  entries: ReadonlyArray<PromptHistory.Entry>,
  portable: (text: string) => string
): Conversation => {
  const instructions: Array<Instruction> = []
  const excluded: Array<Conversation["excluded"][number]> = []
  for (const { line: number, repeat, text, varies } of PromptHistory.repeats(entries).slice(0, maximumRepeats)) {
    const shown = portableText(portable, text)
    const reason = unusable(shown)
    if (reason !== undefined) excluded.push({ number, reason })
    else {
      const [vary, example] = [varies?.vary ?? "", varies?.example ?? ""].map((each) => portableText(portable, each))
      const said = varies !== undefined && unusable(`${vary} ${example}`) === undefined
      instructions.push({
        number,
        text: shown,
        unverified: true,
        repeat,
        ...(said ? { varies: { vary: vary!, example: example! } } : {})
      })
    }
  }
  // Its first line names a history: more are only ever added after it.
  const id = createHash("sha256").update(text.trimStart().split("\n")[0]!).digest("hex").slice(0, 16)
  return { status: "listed", id: `history-${id}`, instructions, excluded }
}

const realPath = (path: string): string | undefined => {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/**
 * Reads the instructions of one conversation file that a flow of this project
 * can be drafted from. Refuses an agent's own transcript, a conversation held
 * in another folder, and a damaged file.
 *
 * A Claude Code or Codex `history.jsonl` offers instead the instructions it
 * repeats, whichever folder each was typed in. That reaches past this project,
 * so it is refused to an agent.
 *
 * @category constructors
 * @since 1.0.0
 */
export const load = Effect.fn("ConversationPromote.load")(function*(file: string, root: string) {
  const path = realPath(file)
  if (path === undefined || !statSync(path).isFile()) {
    return yield* refused("conversation_not_found", `No conversation file at ${JSON.stringify(file)}.`)
  }
  // An agent wrote every prompt in a worker's file, which has the same shape.
  if (basename(dirname(path)) === "workers") {
    return yield* refused("conversation_not_yours", "That file is an agent's transcript, not a conversation.")
  }
  const text = yield* Effect.try({
    try: () => readFileSync(path, "utf8"),
    catch: () => refused("conversation_unreadable", `The conversation file ${JSON.stringify(file)} cannot be read.`)
  })
  const portable = SavedFlow.relativeTo(root)
  const history = PromptHistory.parse(text)
  if (history !== undefined) {
    if ((yield* Delegate.Principal) === "agent") {
      return yield* new CliError.Refused({
        fault: "policy",
        code: "person_only",
        message: "A prompt history holds what you typed in every project, so only you can list it. " +
          "Run smthrs flow draft from your own terminal."
      })
    }
    return repeatedIn(text, history, portable)
  }
  const { entries, session } = yield* parse(text)
  if (realPath(session.cwd) !== realPath(root)) {
    return yield* refused(
      "conversation_elsewhere",
      `That conversation was held in ${JSON.stringify(session.cwd)}. ` +
        "Draft its flow there, or pass that folder as --root."
    )
  }
  const instructions: Array<Instruction> = []
  const excluded: Array<Conversation["excluded"][number]> = []
  for (const turn of turnsOf(entries)) {
    for (const said of delivered(turn)) {
      const shown = portableText(portable, said.text)
      if (shown === "") continue
      const reason = exclusionOf(turn, said, shown)
      if (reason !== undefined) excluded.push({ number: said.number, reason })
      else if (said.by === undefined) instructions.push({ number: said.number, text: shown, unverified: true })
      else instructions.push({ number: said.number, text: shown })
    }
  }
  const conversation: Conversation = { status: "listed", id: session.id, instructions, excluded }
  return conversation
})

/**
 * The person's own words with each changing text replaced by its placeholder.
 * One pass takes the longest text first, so none is replaced inside another.
 */
const parameterized = (
  texts: ReadonlyArray<string>,
  slots: ReadonlyArray<{ readonly vary: string; readonly placeholder: string }>
): ReadonlyArray<string> => {
  const placeholders = new Map(slots.map(({ placeholder, vary }) => [vary, placeholder]))
  const longest = [...placeholders.keys()].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(longest.map(SavedFlow.escaped).join("|"), "g")
  return texts.map((text) => text.replace(pattern, (found) => placeholders.get(found)!))
}

/** One instruction as it was said, or several as ordered steps. */
const taskOf = (steps: ReadonlyArray<string>): string =>
  steps.length === 1
    ? steps[0]!
    : [
      "Do these steps in order. Later steps build on earlier ones.",
      ...steps.map((step, index) => `## Step ${index + 1}\n\n${step}`)
    ].join("\n\n")

/** Names each input after the text it replaces, or by its position when that gives no name or one already used. */
const namesFor = (texts: ReadonlyArray<string>): ReadonlyArray<string> => {
  const names: Array<string> = []
  for (const text of texts) {
    const words = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 32).replace(/-$/, "")
    let position = names.length + 1
    while (names.includes(`input-${position}`)) position++
    names.push(MarkdownFlow.isInputName(words) && !names.includes(words) ? words : `input-${position}`)
  }
  return names
}

const cut = (text: string, length: number): string => [...text].slice(0, length).join("")

/** What `flow list` shows when the person wrote no description: the first line of the first instruction. */
const summaryOf = (text: string): string => `${cut(text.split("\n")[0]!.trim(), 100)} (draft from a conversation)`

const digestOf = (proposal: Pick<Proposal, "conversation" | "flow" | "files">, root: string): string =>
  SavedFlow.digestOf([proposal.conversation, realpathSync(root), proposal.flow], proposal.files)

const choose = "Choose other instructions, or change the text."

/** What a fixed instruction's `note` says when a run adds nothing, and what the offline check adds. */
const noNote = "Nothing to add."
const exampleNote = "Keep the change small."

/** Gateways serve every vendor's models, as `vendor/model`. */
const gateways = ["openrouter", "vercel"]
const direct = ["anthropic", "claude-code", "codex", "openai", ...Object.keys(Providers.compatible)]
  .filter((provider) => !gateways.includes(provider))

/**
 * A model by the name its provider gives it, which means the same on every
 * machine. A dot only precedes a version digit, so a host name does not fit,
 * and neither does an account (`@`), a URL or a path.
 */
const portableModel = new RegExp(
  `^(?:(?:${direct.join("|")}):|(?:${gateways.join("|")}):[a-z0-9][a-z0-9-]*/)[A-Za-z][\\w-]*(?:\\.\\d[\\w-]*)*$`
)

/** Refuses a model a shared file may not name. The refusal never repeats it: it may hold an account or a key. */
const checkModel = (model: string): Effect.Effect<void, CliError.Refused> =>
  Effect.andThen(
    SavedFlow.shareable("Name only the model, as provider:model.", model),
    portableModel.test(model) && !Providers.isDecisionSeat(model)
      ? Effect.void
      : Effect.fail(refused(
        "model_not_portable",
        "The model must be provider:model from a provider Smithers knows, with no account, address or path, " +
          "such as openai:gpt-4o-mini or claude-code:opus."
      ))
  )

/**
 * Drafts the flow a person asked for from the instructions they chose, and
 * checks it offline in an empty project. Writes nothing in this one.
 *
 * @category constructors
 * @since 1.0.0
 */
export const propose = Effect.fn("ConversationPromote.propose")(function*(
  conversation: Conversation,
  request: Request,
  root: string
) {
  yield* SavedFlow.available(root, request.name)
  const wanted = new Set(request.instructions)
  const chosen = conversation.instructions.filter(({ number }) => wanted.delete(number))
  const [missing] = wanted
  if (missing !== undefined) {
    const reason = conversation.excluded.find(({ number }) => number === missing)?.reason
    return yield* refused(
      "instruction_not_offered",
      `Instruction ${missing} ${reason === undefined ? "is not in this conversation" : exclusions[reason]}.`
    )
  }
  if (chosen.length === 0) return yield* refused("instructions_required", "Choose at least one instruction.")
  const portable = SavedFlow.relativeTo(root)
  const { also = [], names } = request
  const fixed = request.vary === undefined
  if (fixed && (also.length > 0 || names !== undefined)) {
    return yield* refused("vary_required", "Say what text each named input replaces.")
  }
  const first: Varying = { vary: request.vary ?? noNote, example: request.example ?? (fixed ? exampleNote : undefined) }
  const varying = [first, ...also].map((each, index) => ({
    vary: portableText(portable, each.vary),
    example: portableText(
      portable,
      each.example ?? `${SavedFlow.defaultExample}${index === 0 ? "" : `-${index + 1}`}`
    )
  }))
  const { example, vary } = varying[0]!
  if (varying.some((each) => each.vary === "")) {
    return yield* refused("vary_required", "Say what text changes between runs.")
  }
  yield* shareable(...varying.flatMap((each) => [each.vary, each.example]))
  const named = fixed ? ["note"] : also.length === 0 && names === undefined
    ? undefined
    : names ?? namesFor(varying.map((each) => each.vary))
  if (
    named !== undefined &&
    (named.length !== varying.length || new Set(named).size !== named.length || !named.every(MarkdownFlow.isInputName))
  ) {
    return yield* refused(
      "input_name_invalid",
      "Give each changing text its own name: a lowercase letter, then up to 31 lowercase letters, digits, - or _. " +
        "The name args is taken."
    )
  }
  const inputs = named?.map((name, index) => ({
    name,
    default: varying[index]!.vary,
    example: varying[index]!.example
  }))
  const slots = varying.map((each, index) => ({
    vary: each.vary,
    placeholder: named === undefined ? SavedFlow.placeholder : MarkdownFlow.inputPlaceholder(named[index]!)
  }))
  const said = chosen.map(({ text }) => text)
  const steps = fixed ? said : parameterized(said, slots)
  const unsaid = fixed ? undefined : slots.find(({ placeholder }) => !steps.some((step) => step.includes(placeholder)))
  if (unsaid !== undefined) {
    return yield* refused(
      "vary_not_found",
      `The chosen instructions never say ${JSON.stringify(unsaid.vary)}${
        also.length === 0 ? "" : " outside the other changing text"
      }.`
    )
  }
  const task = taskOf(steps)
  const template = inputs === undefined
    ? `${task}\n\n${SavedFlow.inputNote}`
    : fixed
    ? `${task}\n\n# For this run\n\n${slots[0]!.placeholder}`
    : task
  const varied: SavedFlow.Varied = { template, vary, example, inputs }
  const tasks = SavedFlow.casesOf(varied).map(({ task }) => task)
  const changed = tasks.at(-1)!
  const kept = varying.find((each) => each.example === "" || changed.includes(each.vary))
  if (kept !== undefined) {
    return yield* refused(
      "input_not_separated",
      `With ${JSON.stringify(kept.example)} as input the task still says ${JSON.stringify(kept.vary)}. ` +
        "Use longer varying text, or a new value that does not contain it."
    )
  }
  const description = cut(
    request.description?.trim() || summaryOf(steps[0]!),
    MarkdownFlow.maximumDescriptionLength
  )
  const capabilities = access[request.access]
  const { model } = request
  if (model !== undefined) yield* checkModel(model)
  // JSON is YAML, so every value is data the frontmatter parser cannot misread.
  const header = [
    "---",
    `description: ${JSON.stringify(description)}`,
    ...(model === undefined ? [] : [`model: ${JSON.stringify(model)}`]),
    `capabilities: ${JSON.stringify(capabilities)}`,
    ...(inputs === undefined ? [] : [
      `metadata: ${
        JSON.stringify(
          Object.fromEntries(inputs.map((input) => [`${MarkdownFlow.inputKey}${input.name}`, input.default]))
        )
      }`
    ]),
    // A person starts a drafted flow. Deleting this line offers it to agents too.
    "disable-model-invocation: true",
    "---"
  ].join("\n")
  yield* shareable(description, template, ...tasks)
  if (Buffer.byteLength(template, "utf8") > SavedFlow.maximumTaskBytes) {
    return yield* refused("task_too_large", `The task is over ${SavedFlow.maximumTaskBytes} bytes. ${choose}`)
  }
  const files = SavedFlow.filesOf({
    ...varied,
    name: request.name,
    header,
    source: { conversation: conversation.id }
  })
  const drafted = { conversation: conversation.id, flow: request.name, files }
  const proposal: Proposal = {
    ...drafted,
    status: "proposed",
    instructions: chosen.map(({ number }) => number),
    vary,
    example,
    ...(inputs === undefined ? {} : { inputs }),
    changed,
    ...(model === undefined ? {} : { model }),
    capabilities,
    digest: digestOf(drafted, root),
    check: yield* SavedFlow.rehearse(request.name, files, capabilities, inputs)
  }
  return proposal
})

/**
 * Writes a reviewed proposal, then rediscovers and checks the flow where it now
 * lives. The digest is computed again from the bytes and the folder about to be
 * written, so approval of anything else writes nothing. An agent may propose a
 * draft; only a person accepts one.
 *
 * @category execution
 * @since 1.0.0
 */
export const accept = Effect.fn("ConversationPromote.accept")(function*(
  proposal: Proposal,
  digest: string,
  root: string
) {
  if ((yield* Delegate.Principal) === "agent") return yield* Delegate.personOnly("flow draft --digest")
  const actual = digestOf(proposal, root)
  if (digest !== actual) {
    return yield* refused(
      "digest_mismatch",
      `The reviewed digest is ${digest}, but this save would write ${actual}. Nothing was written; review it again.`
    )
  }
  yield* SavedFlow.available(root, proposal.flow)
  const check = yield* SavedFlow.write(root, proposal.flow, proposal.files)
  const { changed: _changed, files, status: _status, ...rest } = proposal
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
 * Removes the flow {@link accept} wrote from a proposal. A flow whose files
 * changed since is left alone.
 *
 * @category execution
 * @since 1.0.0
 */
export const undo = Effect.fn("ConversationPromote.undo")(function*(proposal: Proposal, root: string) {
  if ((yield* Delegate.Principal) === "agent") return yield* Delegate.personOnly("flow draft")
  yield* SavedFlow.remove(root, proposal.flow, proposal.files)
})

/**
 * Checks a saved flow against its contract, offline and without a model.
 *
 * @category execution
 * @since 1.0.0
 */
export const test = FlowContract.check

const clip = (text: string, length: number): string => {
  const line = text.replace(/\s+/g, " ")
  return line.length > length ? `${line.slice(0, length - 1)}…` : line
}

/**
 * What a person reads before choosing, before accepting, and after a save.
 *
 * @category rendering
 * @since 1.0.0
 */
export const render = (value: Conversation | Proposal | Saved): string => {
  if (value.status === "listed") {
    const width = Math.max(3, ...value.instructions.map(({ number }) => String(number).length))
    const row = (number: number, text: string) => `  ${String(number).padStart(width)}  ${text}`
    const offered = (unverified: true | undefined) =>
      value.instructions.filter((each) => each.repeat === undefined && each.unverified === unverified)
        .map(({ number, text }) => row(number, clip(text, 160)))
    const repeated = value.instructions.flatMap(({ number, repeat, text, varies }) =>
      repeat === undefined ? [] : [
        row(number, clip(text, 160)),
        row(
          number,
          `${repeat.conversations} conversations, ${repeat.days} days, last ${repeat.lastUsed}${
            varies === undefined ? "" : `. ${JSON.stringify(varies.vary)} also said ${JSON.stringify(varies.example)}`
          }`
        ).replace(/^\s*\d+/, (blank) => " ".repeat(blank.length))
      ]
    )
    const sections: ReadonlyArray<readonly [title: string, rows: ReadonlyArray<string>]> = [
      ["Instructions a flow can hold:", offered(undefined)],
      ["Older instructions a button or an agent may have written. Choose only your own:", offered(true)],
      [
        "Repeated instructions. This file does not say who sent them or how they ended. Choose only your own:",
        repeated
      ],
      ["Not offered:", value.excluded.map(({ number, reason }) => row(number, exclusions[reason]))]
    ]
    return terminalSafeLines(
      [
        ...(value.instructions.length === 0 ? ["This file has no instruction to save."] : []),
        ...sections.flatMap(([title, rows]) => rows.length === 0 ? [] : [[title, ...rows].join("\n")])
      ].join("\n\n")
    )
  }
  const facts = [
    ...(value.inputs === undefined
      ? [`Input         args, in place of ${JSON.stringify(value.vary)}`]
      : value.inputs.map((input) =>
        `Input         ${input.name}, in place of ${JSON.stringify(input.default)}, its default`
      )),
    ...(value.model === undefined ? [] : [`Model         ${value.model}`]),
    `Capabilities  ${value.capabilities.join(", ")}`,
    `Source        instructions ${value.instructions.join(", ")} of conversation ${value.conversation}`,
    `Digest        ${value.digest}`,
    `Tested        ${value.check.tested}`,
    `Not tested    ${value.check.notTested} This flow has never run.`
  ]
  const lines = value.status === "proposed"
    ? [
      `Drafted flow ${value.flow}. Nothing is written until you accept this digest.`,
      "",
      ...facts,
      "",
      `--- the task when ${
        (value.inputs ?? [{ name: "args", example: value.example }])
          .map(({ example, name }) => `${name} is ${JSON.stringify(example)}`).join(" and ")
      }`,
      value.changed.trimEnd(),
      ...value.files.flatMap((file) => ["", `--- ${file.path}`, file.contents.trimEnd()]),
      "",
      `To write exactly these files, run the same command again with --digest ${value.digest}`
    ]
    : [
      `Saved draft flow ${value.flow}. The conversation's answers and permissions were not copied.`,
      "",
      ...facts,
      ...value.files.map((path) => `Wrote         ${path}`),
      `Undo          delete ${value.directory}`
    ]
  return terminalSafeLines(lines.join("\n"))
}
