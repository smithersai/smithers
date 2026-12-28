/**
 * Finds the instructions a person repeats across conversations in the prompt
 * history Claude Code and Codex keep: one JSON line per prompt, with no
 * answers, tool results or files. No model is called and nothing is written.
 *
 * Two prompts are the same instruction when their words match without case or
 * the punctuation around them, or when they differ in one word that keeps
 * changing. That word is what the instruction takes as input.
 *
 * @since 1.0.0
 */

import { Option, Schema } from "effect"

/**
 * One prompt a history file records.
 *
 * @since 1.0.0
 * @category models
 */
export interface Entry {
  /** The line it was read from, counted from 1. Later prompts never change it. */
  readonly line: number
  readonly text: string
  /** Epoch milliseconds. */
  readonly at: number
  readonly conversation: string
}

/**
 * An instruction found in several conversations, as it was first said.
 *
 * @since 1.0.0
 * @category models
 */
export interface Repeated {
  readonly line: number
  readonly text: string
  readonly repeat: {
    readonly uses: number
    readonly conversations: number
    /** Distinct UTC days. */
    readonly days: number
    readonly lastUsed: string
  }
  /** The word that changed between uses, and the last other word used in its place. */
  readonly varies?: { readonly vary: string; readonly example: string }
}

const Claude = Schema.Struct({
  display: Schema.String,
  timestamp: Schema.Finite,
  project: Schema.optional(Schema.String),
  /** Older versions leave it out. */
  sessionId: Schema.optional(Schema.String)
})
const Codex = Schema.Struct({ session_id: Schema.String, ts: Schema.Finite, text: Schema.String })
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Union([Claude, Codex])))

const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** The largest time a date can hold. */
const maximumTime = 8.64e15

const entryOf = (line: string, number: number): Entry | undefined => {
  const record = Option.getOrUndefined(decode(line))
  if (record === undefined) return undefined
  const at = "ts" in record ? record.ts * 1000 : record.timestamp
  if (Math.abs(at) > maximumTime) return undefined
  return "ts" in record
    ? { line: number, text: record.text, at, conversation: record.session_id }
    : {
      line: number,
      text: record.display,
      at,
      // Without a session, one folder on one day is the closest thing to a conversation.
      conversation: record.sessionId ?? `${record.project ?? ""} ${day(at)}`
    }
}

/**
 * Reads a prompt history, or `undefined` when the text is not one. Its first
 * record decides. A later line this version cannot read is left out, because
 * another program owns the format and may be writing the file now.
 *
 * @since 1.0.0
 * @category constructors
 */
export const parse = (text: string): ReadonlyArray<Entry> | undefined => {
  const lines = text.split("\n")
  const first = lines.findIndex((line) => line.trim() !== "")
  if (first === -1 || entryOf(lines[first]!, first + 1) === undefined) return undefined
  return lines.flatMap((line, index) => entryOf(line, index + 1) ?? [])
}

/** The fewest conversations and days a repeat is found in. Text one agent sends to many conversations lands on one day. */
const minimum = { conversations: 3, days: 2 }
/** The fewest words an instruction keeps. Shorter ones answer something said before. */
const minimumWords = 3
/** The longest instruction compared, in characters, and the longest one that may vary in one word. */
const maximumLength = { same: 4000, varying: 400 }

/** Text that is a command, or stands for something the history does not hold. */
const incomplete = /^[/!#]|\[(?:Pasted text|Image|\.\.\.Truncated text) #\d+/

const edges = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu
/** Punctuation around a word that a changing text leaves out. A leading `.`, `/`, `#` or `-` is part of a name. */
const wrapping = /^["'`([{<]+|[\s"'`)\]}>.,;:!?]+$/g

interface Prompt extends Entry {
  readonly said: ReadonlyArray<string>
  /** Each word without its case or the punctuation around it. */
  readonly words: ReadonlyArray<string>
}

interface Group {
  readonly members: ReadonlyArray<Prompt>
  /** The position of the word that changes. */
  readonly slot?: number
}

const promptOf = (entry: Entry): Prompt | undefined => {
  const text = entry.text.trim()
  if (text.length > maximumLength.same || incomplete.test(text)) return undefined
  const said = text.split(/\s+/)
  if (said.length < minimumWords) return undefined
  return { ...entry, text, said, words: said.map((word) => word.toLowerCase().replace(edges, "") || word) }
}

const distinct = <A, B>(items: ReadonlyArray<A>, key: (item: A) => B): number => new Set(items.map(key)).size

const groupBy = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyMap<string, ReadonlyArray<A>> => {
  const groups = new Map<string, Array<A>>()
  for (const item of items) {
    const group = groups.get(key(item))
    if (group === undefined) groups.set(key(item), [item])
    else group.push(item)
  }
  return groups
}

const conversationsOf = (members: ReadonlyArray<Prompt>): number =>
  distinct(members, ({ conversation }) => conversation)

/** Whether a group is still one repeated instruction. */
const repeated = ({ members, slot }: Group): boolean => {
  const conversations = conversationsOf(members)
  if (conversations < minimum.conversations || distinct(members, ({ at }) => day(at)) < minimum.days) return false
  if (slot === undefined) return true
  // A word most conversations share is part of the instruction, not its input.
  const byWord = groupBy(members, ({ words }) => words[slot]!)
  return [...byWord.values()].every((same) => conversationsOf(same) * 2 <= conversations)
}

const latest = (members: ReadonlyArray<Prompt>): Prompt => members.reduce((a, b) => b.at >= a.at ? b : a)

const describe = ({ members, slot }: Group): Repeated => {
  // The first line stands for the group. Later prompts can still regroup it under an earlier line.
  const { line, said, text, words } = members[0]!
  const repeat = {
    uses: members.length,
    conversations: conversationsOf(members),
    days: distinct(members, ({ at }) => day(at)),
    lastUsed: day(latest(members).at)
  }
  if (slot === undefined) return { line, text, repeat }
  const wordIn = (prompt: Pick<Prompt, "said">) => prompt.said[slot]!.replace(wrapping, "")
  const vary = wordIn({ said })
  const example = wordIn(latest(members.filter((member) => member.words[slot] !== words[slot])))
  // The draft replaces every mention, so a word that is also part of another one is left for the person to choose.
  return vary.length > 1 && text.split(vary).length === 2 && !example.includes(vary) && example !== ""
    ? { line, text, repeat, varies: { vary, example } }
    : { line, text, repeat }
}

/**
 * The instructions found in at least three conversations on at least two days,
 * the most repeated first. Each prompt counts towards one of them.
 *
 * @since 1.0.0
 * @category conversions
 */
export const repeats = (entries: ReadonlyArray<Entry>): ReadonlyArray<Repeated> => {
  const prompts = entries.flatMap((entry) => promptOf(entry) ?? [])
  const same = groupBy(prompts, ({ words }) => words.join(" "))
  // Every prompt under each of its words left out, so two that share a key differ in that word alone.
  const slots = groupBy(
    [...same.values()].flatMap((members) => {
      const { text, words } = members[0]!
      if (words.length <= minimumWords || text.length > maximumLength.varying) return []
      return words.map((_, slot) => ({
        members,
        slot,
        key: `${slot} ${[...words.slice(0, slot), "\0", ...words.slice(slot + 1)].join(" ")}`
      }))
    }),
    ({ key }) => key
  )
  const candidates: ReadonlyArray<Group> = [
    ...[...same.values()].map((members) => ({ members })),
    ...[...slots.values()].filter((sharing) => sharing.length > 1).map((sharing) => ({
      members: sharing.flatMap(({ members }) => members).sort((a, b) => a.line - b.line),
      slot: sharing[0]!.slot
    }))
  ].filter(repeated)
  const size = new Map(candidates.map((group) => [group, conversationsOf(group.members)]))
  const taken = new Set<number>()
  const found: Array<Repeated> = []
  for (const group of [...candidates].sort((a, b) => size.get(b)! - size.get(a)!)) {
    const left = { ...group, members: group.members.filter(({ line }) => !taken.has(line)) }
    if (!repeated(left)) continue
    for (const { line } of left.members) taken.add(line)
    found.push(describe(left))
  }
  return found.sort((a, b) => b.repeat.conversations - a.repeat.conversations || b.repeat.uses - a.repeat.uses)
}
