/**
 * Trust-scoped generation quarantine for the action cache.
 *
 * A catastrophic cache event (a false hit caught by a cold check, a content
 * mismatch, a poisoned shared entry) makes one key, or a whole generation of
 * keys, suspect. Deleting the entry is not enough: a lookup already in flight
 * can still answer with it, and a delayed writer that ran against the poisoned
 * state can publish it again after the delete. Quarantine closes both:
 *
 * 1. A durable tombstone is written first. From that moment every read through
 *    a fenced store answers a miss without consulting any tier (local, peer,
 *    coordinator, shared), and every publication under the key is dropped.
 * 2. Only then does cleanup run, such as the conditional fenced
 *    `DELETE /ac/{key}?recordedRunId=...&recordedEventSeq=...` of the one row
 *    the event recorded. A writer that lands after the delete is still fenced.
 *
 * Quarantine is scoped to a trust partition (a tenant, a publish namespace):
 * quarantining a key in one partition never fences another partition's reads.
 * A generation quarantine fences every entry that generation published and
 * every read a store of that generation makes. A store opened under a newer
 * generation still refuses the fenced generation's entries, and entries of
 * unknown generation, until an honest rebuild publishes them again under its
 * own generation or the tombstone is explicitly released. A publication the
 * quarantine refuses rejects with {@link PublicationFenced}; it is never
 * reported as stored.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import { createHash, randomUUID } from "node:crypto"
import * as Fs from "node:fs/promises"
import * as NodePath from "node:path"
import { type CachedResult, type CacheGetOptions, type CacheStore, sanitizeKey } from "./Cache.ts"

/**
 * The trust partition and key generation one store reads under.
 *
 * @category models
 * @since 1.0.0
 */
export interface Scope {
  /** The trust partition: a tenant, repository lineage or publish namespace. */
  readonly partition: string
  /** The key generation the partition currently reads. */
  readonly generation: string
}

/**
 * Durable quarantine tombstones.
 *
 * A key tombstone is scoped to the partition, never to a generation, so a
 * quarantined key stays fenced across every later generation until it is
 * released. A generation tombstone fences every entry published under that
 * generation, whichever generation reads it later: bumping the generation
 * never re-exposes a fenced entry. Only {@link Ledger.releaseKey} and
 * {@link Ledger.releaseGeneration} lift a tombstone.
 *
 * The optional members let a ledger that only fences keep working; the
 * ledgers here implement all of them.
 *
 * @category models
 * @since 1.0.0
 */
export interface Ledger {
  /**
   * Whether a read of `key` in the scope's partition is refused: the key is
   * quarantined, the scope's generation is, or the generation the key's entry
   * was published under is. An entry whose publishing generation is unknown
   * is refused while any generation of the partition is quarantined.
   */
  readonly fenced: (scope: Scope, key: string) => Promise<boolean>
  /** Durably quarantines one key in the scope's partition; resolves only once the tombstone is durable. */
  readonly quarantineKey: (scope: Scope, key: string, reason: string) => Promise<void>
  /** Durably quarantines the scope's whole generation in its partition. */
  readonly quarantineGeneration: (scope: Scope, reason: string) => Promise<void>
  /**
   * Whether a publication of `key` under the scope is refused: the key or the
   * scope's own generation is quarantined. An entry an earlier, quarantined
   * generation published does not refuse an honest rebuild under a newer one.
   * A ledger without it refuses publications as {@link Ledger.fenced} refuses reads.
   */
  readonly publicationFenced?: ((scope: Scope, key: string) => Promise<boolean>) | undefined
  /** Durably records that `key`'s entry in the scope's partition was published under the scope's generation. */
  readonly published?: ((scope: Scope, key: string) => Promise<void>) | undefined
  /** Lifts one key's tombstone in the scope's partition. */
  readonly releaseKey?: ((scope: Scope, key: string) => Promise<void>) | undefined
  /** Lifts the scope's generation tombstone in its partition. */
  readonly releaseGeneration?: ((scope: Scope) => Promise<void>) | undefined
}

/**
 * A ledger that implements every member.
 *
 * @category models
 * @since 1.0.0
 */
export type CompleteLedger = Required<{ readonly [K in keyof Ledger]: NonNullable<Ledger[K]> }>

/**
 * A cache store whose every read and publication is checked against a
 * quarantine ledger first.
 *
 * @category models
 * @since 1.0.0
 */
export interface FencedStore extends CacheStore {
  /** Whether a lookup or publication of `key` through this store was refused by the quarantine. */
  readonly fenced: (key: string) => boolean
}

/**
 * The refusal of a publication under a quarantined key or generation. A
 * fenced publication stored nothing, so {@link fence}'s `put` rejects with it
 * rather than resolving as if it had stored.
 *
 * @category errors
 * @since 1.0.0
 */
export class PublicationFenced extends Data.TaggedError("smithers-build/PublicationFenced")<{
  readonly key: string
  readonly scope: Scope
  readonly message: string
}> {}

/**
 * Whether `cause` is a {@link PublicationFenced} refusal.
 *
 * @category guards
 * @since 1.0.0
 */
export const isPublicationFenced = (cause: unknown): cause is PublicationFenced => cause instanceof PublicationFenced

const nameOf = (...parts: ReadonlyArray<string>): string =>
  createHash("sha256").update(parts.join("\0"), "utf8").digest("hex")

const keyTombstone = (scope: Scope, key: string): string => `key-${nameOf(scope.partition, key)}`
const generationPrefix = (partition: string): string => `generation-${nameOf(partition)}-`
const generationTombstone = (partition: string, generation: string): string =>
  `${generationPrefix(partition)}${nameOf(generation)}`
const publicationRecord = (scope: Scope, key: string): string => `published-${nameOf(scope.partition, key)}`

const assertScope = (scope: Scope): void => {
  if (scope.partition.length === 0 || scope.generation.length === 0) {
    throw new TypeError("a quarantine scope names a partition and a generation")
  }
}

/**
 * The read check every ledger here shares: the key, the scope's generation,
 * then the generation that published the entry, failing closed on an unknown
 * publisher while any generation of the partition is quarantined.
 */
const readFenced = async (
  scope: Scope,
  key: string,
  io: {
    readonly has: (name: string) => Promise<boolean>
    readonly publisher: (scope: Scope, key: string) => Promise<string | undefined>
    readonly anyGeneration: (partition: string) => Promise<boolean>
  }
): Promise<boolean> => {
  if (await io.has(keyTombstone(scope, key))) return true
  if (await io.has(generationTombstone(scope.partition, scope.generation))) return true
  const publisher = await io.publisher(scope, key)
  return publisher === undefined
    ? io.anyGeneration(scope.partition)
    : io.has(generationTombstone(scope.partition, publisher))
}

/**
 * An in-process ledger, for one process's sessions and for tests.
 *
 * @category constructors
 * @since 1.0.0
 */
export const memoryLedger = (): CompleteLedger => {
  const tombstones = new Set<string>()
  const publishers = new Map<string, string>()
  const has = (name: string) => Promise.resolve(tombstones.has(name))
  return {
    fenced: (scope, key) =>
      readFenced(scope, key, {
        has,
        publisher: (scope, key) => Promise.resolve(publishers.get(publicationRecord(scope, key))),
        anyGeneration: (partition) =>
          Promise.resolve([...tombstones].some((name) => name.startsWith(generationPrefix(partition))))
      }),
    publicationFenced: async (scope, key) =>
      tombstones.has(keyTombstone(scope, key)) ||
      tombstones.has(generationTombstone(scope.partition, scope.generation)),
    published: async (scope, key) => {
      assertScope(scope)
      publishers.set(publicationRecord(scope, key), scope.generation)
    },
    quarantineKey: async (scope, key) => {
      assertScope(scope)
      tombstones.add(keyTombstone(scope, key))
    },
    quarantineGeneration: async (scope) => {
      assertScope(scope)
      tombstones.add(generationTombstone(scope.partition, scope.generation))
    },
    releaseKey: async (scope, key) => {
      assertScope(scope)
      tombstones.delete(keyTombstone(scope, key))
    },
    releaseGeneration: async (scope) => {
      assertScope(scope)
      tombstones.delete(generationTombstone(scope.partition, scope.generation))
    }
  }
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await Fs.lstat(path)
    return true
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false
    // A tombstone that cannot be examined is treated as present: quarantine fails closed.
    return true
  }
}

/**
 * A ledger of tombstone files in `directory`, shared by every process on the
 * host that reads the same cache. A tombstone or publication record is
 * written to a temporary file, flushed, and renamed into place, so it is
 * either whole or absent. A directory that cannot be listed or a record that
 * cannot be read fails closed.
 *
 * @category constructors
 * @since 1.0.0
 */
export const fileLedger = (directory: string): CompleteLedger => {
  const write = async (name: string, record: object): Promise<void> => {
    await Fs.mkdir(directory, { recursive: true })
    const temporary = NodePath.join(directory, `.${name}.${randomUUID()}.tmp`)
    const handle = await Fs.open(temporary, "wx", 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(record)}\n`)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await Fs.rename(temporary, NodePath.join(directory, name))
  }
  const remove = async (name: string): Promise<void> => {
    await Fs.rm(NodePath.join(directory, name), { force: true })
  }
  const has = (name: string) => exists(NodePath.join(directory, name))
  /** The generation a record names, or undefined when none was recorded or it cannot be read. */
  const publisher = async (scope: Scope, key: string): Promise<string | undefined> => {
    let text: string
    try {
      text = await Fs.readFile(NodePath.join(directory, publicationRecord(scope, key)), "utf8")
    } catch {
      return undefined
    }
    try {
      const record = JSON.parse(text) as { readonly generation?: unknown }
      return typeof record.generation === "string" && record.generation.length > 0 ? record.generation : undefined
    } catch {
      return undefined
    }
  }
  const anyGeneration = async (partition: string): Promise<boolean> => {
    let names: ReadonlyArray<string>
    try {
      names = await Fs.readdir(directory)
    } catch (cause) {
      // No directory holds no tombstone; anything else cannot be examined and fails closed.
      return (cause as NodeJS.ErrnoException).code !== "ENOENT"
    }
    return names.some((name) => name.startsWith(generationPrefix(partition)))
  }
  return {
    fenced: (scope, key) => readFenced(scope, key, { has, publisher, anyGeneration }),
    publicationFenced: async (scope, key) =>
      (await has(keyTombstone(scope, key))) || has(generationTombstone(scope.partition, scope.generation)),
    published: async (scope, key) => {
      assertScope(scope)
      await write(publicationRecord(scope, key), { partition: scope.partition, key, generation: scope.generation })
    },
    quarantineKey: async (scope, key, reason) => {
      assertScope(scope)
      await write(keyTombstone(scope, key), { partition: scope.partition, key, reason })
    },
    quarantineGeneration: async (scope, reason) => {
      assertScope(scope)
      await write(generationTombstone(scope.partition, scope.generation), {
        partition: scope.partition,
        generation: scope.generation,
        reason
      })
    },
    releaseKey: async (scope, key) => {
      assertScope(scope)
      await remove(keyTombstone(scope, key))
    },
    releaseGeneration: async (scope) => {
      assertScope(scope)
      await remove(generationTombstone(scope.partition, scope.generation))
    }
  }
}

/**
 * Fences `store` with `ledger` under `scope`.
 *
 * A read asks the ledger before the store, so a quarantined key is never read
 * from any tier, and asks again after the store answers, so a quarantine that
 * lands while the read is in flight still refuses its answer. A publication
 * under a quarantined key or generation never reaches the store and rejects
 * with {@link PublicationFenced}: it stored nothing. A publication that
 * reached the store is recorded with the scope's generation, so a later
 * quarantine of that generation fences it under every generation.
 *
 * @category constructors
 * @since 1.0.0
 */
export const fence = (store: CacheStore, ledger: Ledger, scope: Scope): FencedStore => {
  assertScope(scope)
  const refused = new Set<string>()
  const refuse = (key: string): null => {
    refused.add(key)
    return null
  }
  const publicationFenced = ledger.publicationFenced ?? ledger.fenced
  return {
    async get(key: string, options?: CacheGetOptions): Promise<CachedResult | null> {
      if (await ledger.fenced(scope, key)) return refuse(key)
      const answer = await store.get(key, options)
      if (answer !== null && await ledger.fenced(scope, key)) return refuse(key)
      return answer
    },
    async put(key, result, options) {
      if (await publicationFenced(scope, key)) {
        refused.add(key)
        options?.cobuild?.onPublish(false)
        throw new PublicationFenced({
          key,
          scope,
          message: `a quarantine fenced the publication of ${key} in ${scope.partition}`
        })
      }
      await store.put(key, result, options)
      // Recorded only after the store holds it: a lost record leaves the entry
      // of unknown generation, which a generation quarantine still fences.
      await ledger.published?.(scope, key)
    },
    ...(store.recordExecutionCost === undefined ? {} : { recordExecutionCost: store.recordExecutionCost }),
    ...(store.telemetry === undefined ? {} : { telemetry: store.telemetry }),
    close: () => store.close(),
    fenced: (key) => refused.has(key)
  }
}

/**
 * What one quarantine did.
 *
 * @category models
 * @since 1.0.0
 */
export interface Quarantined {
  /** The tombstone is durable: every fenced read of the key now misses. */
  readonly fenced: true
  /** Whether cleanup removed the row the event recorded. */
  readonly deleted: boolean
}

/**
 * Quarantines `key` and then cleans it up, in that order.
 *
 * `cleanup` runs only after the tombstone is durable, so no read between the
 * two can answer with the suspect entry, and a delayed writer that publishes
 * after cleanup is still fenced. A failing cleanup leaves the key quarantined.
 *
 * @category operations
 * @since 1.0.0
 */
export const quarantine = async (options: {
  readonly ledger: Ledger
  readonly scope: Scope
  readonly key: string
  readonly reason: string
  readonly cleanup?: ((key: string) => Promise<boolean>) | undefined
}): Promise<Quarantined> => {
  await options.ledger.quarantineKey(options.scope, options.key, options.reason)
  const deleted = options.cleanup === undefined ? false : await options.cleanup(options.key)
  return { fenced: true, deleted }
}

/**
 * Removes one key's local entry file from the cache directory `cacheRoot`
 * (the resolved `<cacheDirectory>/cache`), reporting whether it existed.
 *
 * @category operations
 * @since 1.0.0
 */
export const removeLocalEntry = (cacheRoot: string) => async (key: string): Promise<boolean> => {
  const safe = sanitizeKey(key)
  try {
    await Fs.unlink(NodePath.join(cacheRoot, safe.slice(0, 2), `${safe}.json`))
    return true
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false
    throw cause
  }
}

class QuarantineRefused extends Data.TaggedError("smithers-build/QuarantineRefused")<{
  readonly key: string
  readonly status: number
  readonly message: string
}> {}

/**
 * The fenced remote delete a quarantine cleans a shared entry up with:
 * `DELETE /ac/{key}?recordedRunId=...&recordedEventSeq=...&quarantine=1`.
 * The service records its own tombstone before the conditional delete, so a
 * delayed writer cannot republish the key there either. Resolves whether the
 * recorded row was deleted; any response but 200 rejects.
 *
 * @category operations
 * @since 1.0.0
 */
export const remoteDelete = (options: {
  readonly endpoint: string
  readonly writeToken: () => string | undefined
  readonly recorded?: { readonly runId: string; readonly eventSeq: number } | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly signal?: AbortSignal | undefined
}) =>
async (key: string): Promise<boolean> => {
  const url = new URL(`${options.endpoint.replace(/\/+$/, "")}/ac/${encodeURIComponent(key)}`)
  if (options.recorded !== undefined) {
    url.searchParams.set("recordedRunId", options.recorded.runId)
    url.searchParams.set("recordedEventSeq", String(options.recorded.eventSeq))
  }
  url.searchParams.set("quarantine", "1")
  const headers = new Headers()
  const token = options.writeToken()
  if (token !== undefined) headers.set("authorization", `Bearer ${token}`)
  const response = await (options.fetch ?? globalThis.fetch)(url, {
    method: "DELETE",
    headers,
    ...(options.signal === undefined ? {} : { signal: options.signal })
  })
  const body = await response.text()
  if (response.status !== 200) {
    throw new QuarantineRefused({
      key,
      status: response.status,
      message: `the cache refused the quarantine of ${key}: HTTP ${response.status}`
    })
  }
  return (JSON.parse(body) as { readonly deleted?: unknown }).deleted === true
}
