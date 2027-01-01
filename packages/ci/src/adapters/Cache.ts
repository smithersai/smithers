/**
 * The cache authority port over the cache layers a host reads: quarantine
 * writes a durable tombstone for every key, then for the generation the
 * partition reads, in every layer's trust-scoped ledger (local store, peer
 * cache, warm coordinator, shared backend) before any conditional delete
 * runs, so no read between the two answers with a suspect entry and a delayed
 * writer cannot resurrect it. Only then does the partition open its next
 * generation: every later run reads under it and misses what the fenced
 * generation published until an honest rebuild stores it again. Fix proposals
 * come from an agent and are validated in shadow by the cache interpreter's
 * independent checks; recurrence answers are decoded strictly.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import { createHash, randomUUID } from "node:crypto"
import * as Fs from "node:fs/promises"
import * as Path from "node:path"
import { answer, decodeStrict, type Demand, JudgeReply } from "../chain/index.ts"
import { type Shadow, ShadowError, validateFix } from "../execution/CacheFlow.ts"
import { CacheAuthorityError, type CacheAuthorityShape } from "../ports/index.ts"
import { run } from "./Process.ts"

/**
 * A trust partition and the key generation it reads.
 *
 * @category models
 * @since 1.0.0
 */
export interface Scope {
  readonly partition: string
  readonly generation: string
}

/**
 * One cache layer's durable quarantine ledger.
 *
 * @category models
 * @since 1.0.0
 */
export interface Ledger {
  readonly quarantineKey: (scope: Scope, key: string, reason: string) => Promise<void>
  readonly quarantineGeneration: (scope: Scope, reason: string) => Promise<void>
}

/**
 * The key generation a partition reads and the quarantine that opened it (`null` for the first).
 *
 * @category models
 * @since 1.0.0
 */
export interface Generation {
  readonly number: number
  readonly name: string
  readonly openedBy: string | null
}

/**
 * The durable generation of every partition.
 *
 * @category models
 * @since 1.0.0
 */
export interface Generations {
  /** The generation `partition` reads now; a store that cannot be read rejects. */
  readonly current: (partition: string) => Promise<Generation>
  /** Open the generation after `from` for the quarantine `by`; one another quarantine already opened is kept. */
  readonly advance: (partition: string, from: Generation, by: string) => Promise<void>
}

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex")

/**
 * Generations kept as one immutable file per opened generation in `directory`, named `<prefix><n>`. A partition
 * with no file reads generation 1, the generation every entry published before the store existed belongs to. Each
 * file is written whole under `.pending`, flushed, and linked into place only if no other quarantine opened it
 * first. A directory or file that cannot be read rejects, so no run reads under a generation it cannot name.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const fileGenerations = (directory: string, prefix: string): Generations => {
  const name = (number: number): string => `${prefix}${number}`
  const fileOf = (partition: string, number: number) => Path.join(directory, `${sha256(partition)}-${number}.json`)
  const current = async (partition: string): Promise<Generation> => {
    const stem = `${sha256(partition)}-`
    let names: ReadonlyArray<string> = []
    try {
      names = await Fs.readdir(directory)
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause
    }
    const opened = names.filter((file) => file.startsWith(stem) && file.endsWith(".json"))
      .map((file) => Number(file.slice(stem.length, -".json".length)))
      .filter((number) => Number.isSafeInteger(number) && number > 1)
    if (opened.length === 0) return { number: 1, name: name(1), openedBy: null }
    const number = Math.max(...opened)
    const record = JSON.parse(await Fs.readFile(fileOf(partition, number), "utf8")) as { readonly by?: unknown }
    if (typeof record.by !== "string" || record.by.length === 0) throw new TypeError(`generation ${number} is corrupt`)
    return { number, name: name(number), openedBy: record.by }
  }
  const advance = async (partition: string, from: Generation, by: string): Promise<void> => {
    const pending = Path.join(directory, ".pending")
    await Fs.mkdir(pending, { recursive: true })
    const number = from.number + 1
    const temporary = Path.join(pending, `${randomUUID()}.tmp`)
    const handle = await Fs.open(temporary, "wx", 0o600)
    try {
      await handle.writeFile(`${JSON.stringify({ partition, generation: name(number), by })}\n`)
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      await Fs.link(temporary, fileOf(partition, number))
    } catch (cause) {
      // Another quarantine opened it first: the partition already reads past `from`.
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause
    } finally {
      await Fs.rm(temporary, { force: true })
    }
  }
  return { current, advance }
}

/**
 * The scope a run of `partition` reads under now.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const readScope = async (generations: Generations, partition: string): Promise<Scope> => ({
  partition,
  generation: (await generations.current(partition)).name
})

/**
 * The agent behind fix proposals and recurrence questions; both answer unvalidated data.
 *
 * @category models
 * @since 1.0.0
 */
export interface CacheAgent {
  readonly proposeFix: (
    demand: Extract<Demand, { readonly kind: "proposeCacheFix" }>
  ) => Effect.Effect<unknown, CacheAuthorityError>
  readonly judge: (
    demand: Extract<Demand, { readonly kind: "judgeBenignRecurrence" }>
  ) => Effect.Effect<unknown, CacheAuthorityError>
}

/**
 * What the cache authority needs from its host.
 *
 * @category models
 * @since 1.0.0
 */
export interface CacheAuthorityOptions {
  readonly issuer: string
  /** Where each partition's current generation is kept; a quarantine opens the next one last. */
  readonly generations: Generations
  /** Every layer that serves reads, fenced first. */
  readonly ledgers: ReadonlyArray<Ledger>
  /** Conditional deletes (`DELETE /ac/{key}?recordedRunId=...&recordedEventSeq=...`), run after every fence. */
  readonly cleanups: ReadonlyArray<(key: string) => Promise<boolean>>
  readonly agent: CacheAgent
  /** The target of an improvement case, in shadow. */
  readonly shadowOf: (caseId: string) => Effect.Effect<Shadow, CacheAuthorityError>
}

const decodeJudge = decodeStrict(JudgeReply)

const uncertain = { judgment: "uncertain", rationale: null, modelDigest: null } as const

/**
 * A cache authority over a host's cache layers and agent.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const makeCacheAuthority = (options: CacheAuthorityOptions): CacheAuthorityShape => ({
  quarantine: (key, demand) =>
    Effect.gen(function*() {
      const failed = () => new CacheAuthorityError({ reason: "unavailable", key })
      const partition = demand.trustScope
      const generation = yield* Effect.tryPromise({ try: () => options.generations.current(partition), catch: failed })
      // This quarantine already opened the generation the partition reads: every fence and delete before it held.
      if (generation.openedBy === key) return
      const scope = { partition, generation: generation.name }
      // Every fence is durable before the first delete: a failed fence leaves the keys fenced where it held.
      for (const ledger of options.ledgers) {
        for (const cacheKey of demand.keys) {
          yield* Effect.tryPromise({ try: () => ledger.quarantineKey(scope, cacheKey, key), catch: failed })
        }
        yield* Effect.tryPromise({ try: () => ledger.quarantineGeneration(scope, key), catch: failed })
      }
      for (const cleanup of options.cleanups) {
        for (const cacheKey of demand.keys) yield* Effect.tryPromise({ try: () => cleanup(cacheKey), catch: failed })
      }
      yield* Effect.tryPromise({ try: () => options.generations.advance(partition, generation, key), catch: failed })
    }),
  proposeFix: (key, demand) =>
    Effect.gen(function*() {
      const proposal = yield* options.agent.proposeFix(demand)
      const shadow = yield* options.shadowOf(demand.caseId)
      return answer(key, demand.scopeDigest, options.issuer, yield* validateFix(proposal, shadow))
    }),
  judge: (key, demand) =>
    Effect.gen(function*() {
      const decoded = decodeJudge(yield* options.agent.judge(demand))
      return answer(key, demand.scopeDigest, options.issuer, decoded.ok ? decoded.value : uncertain)
    })
})

/**
 * A target in shadow run as a child process: its outputs are the digest of its exit status and standard output.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const processShadow = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly inputs: Readonly<Record<string, string>>
}): Shadow => ({
  inputs: options.inputs,
  run: (inputs) =>
    Effect.map(
      Effect.mapError(
        run(options.command, options.args, { cwd: options.cwd, env: inputs }),
        (error) => new ShadowError({ reason: error.detail })
      ),
      (exited) => createHash("sha256").update(`${exited.code}\u0000${exited.stdout}`, "utf8").digest("hex")
    )
})
