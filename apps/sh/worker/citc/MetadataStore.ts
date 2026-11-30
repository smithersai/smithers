/**
 * Injected mutable MetadataStore service for Layer 1 (`@smithers/hub`).
 *
 * Provides atomic `createIfAbsent` and `compareAndSwap` across Memory and SQL
 * (Cloudflare Durable Object SQLite `citc_kv` table) so concurrent commits,
 * stack lands, rebases, repo/sandbox creations, and blob-scope updates never
 * suffer lost updates.
 */
import { Context, Effect, Layer } from "effect"
import { HubStorageError } from "./Errors.ts"
import type { EntryKind } from "./Manifest.ts"

export type RepoRole = "maintainer" | "contributor" | "viewer"

export interface RepoRecord {
  readonly id: string
  readonly org: string
  readonly name: string
  readonly defaultBranch: string
  readonly visibility: "public" | "private"
  readonly createdAt: number
}

export interface CommitRecord {
  readonly commitId: string
  readonly repoId: string
  readonly parentIds: ReadonlyArray<string>
  readonly manifestSha256: string
  readonly gitTreeOid: string
  readonly gitCommitOid: string
  readonly author: string
  readonly message: string
  readonly timestampSec: number
}

export interface RefRecord {
  readonly repoId: string
  readonly name: string
  readonly commitId: string
  readonly updatedAt: number
}

export interface StackRecord {
  readonly stackId: string
  readonly repoId: string
  readonly owner: string
  readonly displayName: string
  readonly baseRef: string
  readonly baseCommitId: string
  readonly headRef: string
  readonly commitIds: ReadonlyArray<string>
  readonly status: "open" | "landed" | "abandoned"
  readonly createdAt: number
  readonly updatedAt: number
}

export interface SandboxMountRecord {
  readonly repoId: string
  readonly ref: string
  readonly baseCommitId: string
  readonly writable: boolean
  readonly forkBaseCommitId?: string
}

export interface MetadataTransaction {
  readonly checks: ReadonlyArray<{ readonly namespace: string; readonly key: string; readonly expectedJson: string | undefined }>
  readonly writes: ReadonlyArray<{ readonly namespace: string; readonly key: string; readonly valueJson: string }>
}

export interface OverlayEntryRecord {
  readonly repoId: string
  readonly path: string
  readonly op: "put" | "mkdir" | "symlink" | "tombstone"
  readonly kind?: EntryKind | undefined
  readonly mode?: number | undefined
  readonly size?: number | undefined
  readonly sha256?: string | undefined
  readonly target?: string | undefined
}

export interface SandboxRecord {
  /** Original accepted generations, including after response loss and later commits. */
  readonly commitReceiptGenerations?: Readonly<Record<string, number>>
  /** Proof digest to immutable commit, in acceptance order; no file contents. */
  readonly commitReceipts?: Readonly<Record<string, string>>
  readonly sandboxId: string
  readonly owner: string
  readonly allowedActors: ReadonlyArray<string>
  readonly generation: number
  readonly mounts: ReadonlyArray<SandboxMountRecord>
  readonly overlay: ReadonlyArray<OverlayEntryRecord>
  readonly parentSandboxId?: string | undefined
  readonly updatedAt: number
}

export interface PackageStoreRecord {
  readonly manager: "pnpm" | "bun"
  readonly key: string
  readonly os: string
  readonly arch: string
  readonly lockfileHash: string
  readonly manifestSha256: string
  readonly entryCount: number
  readonly createdAt: number
}

export interface SqlExecutor {
  atomic(transaction: MetadataTransaction): Promise<boolean>
  get(namespace: string, key: string): Promise<string | undefined>
  put(namespace: string, key: string, valueJson: string): Promise<void>
  createIfAbsent(namespace: string, key: string, valueJson: string): Promise<boolean>
  compareAndSwap(
    namespace: string,
    key: string,
    expectedJson: string | undefined,
    nextJson: string,
  ): Promise<boolean>
  del(namespace: string, key: string): Promise<void>
  list(namespace: string, prefix?: string): Promise<ReadonlyArray<string>>
}

export interface MetadataStoreService {
  readonly atomic: (transaction: MetadataTransaction) => Effect.Effect<boolean, HubStorageError>
  readonly get: (namespace: string, key: string) => Effect.Effect<string | undefined, HubStorageError>
  readonly put: (
    namespace: string,
    key: string,
    valueJson: string,
  ) => Effect.Effect<void, HubStorageError>
  readonly createIfAbsent: (
    namespace: string,
    key: string,
    valueJson: string,
  ) => Effect.Effect<boolean, HubStorageError>
  readonly compareAndSwap: (
    namespace: string,
    key: string,
    expectedJson: string | undefined,
    nextJson: string,
  ) => Effect.Effect<boolean, HubStorageError>
  readonly del: (namespace: string, key: string) => Effect.Effect<void, HubStorageError>
  readonly list: (
    namespace: string,
    prefix?: string,
  ) => Effect.Effect<ReadonlyArray<string>, HubStorageError>
}

export class MetadataStore extends Context.Service<MetadataStore, MetadataStoreService>()(
  "@smthrs/sh/citc/MetadataStore",
) {}

export const MetadataStoreMemory: Layer.Layer<MetadataStore> = Layer.effect(
  MetadataStore,
  Effect.sync(() => {
    const store = new Map<string, Map<string, string>>()
    const ensureNs = (ns: string) => {
      let m = store.get(ns)
      if (!m) {
        m = new Map<string, string>()
        store.set(ns, m)
      }
      return m
    }
    return {
      atomic: (transaction) => transaction.writes.length === 0
        ? Effect.fail(new HubStorageError({ operation: "metadata.memory.atomic", message: "Atomic metadata transaction requires writes" }))
        : Effect.sync(() => {
        if (transaction.checks.some((check) => store.get(check.namespace)?.get(check.key) !== check.expectedJson)) return false
        for (const write of transaction.writes) ensureNs(write.namespace).set(write.key, write.valueJson)
        return true
      }),
      get: (ns, k) => Effect.sync(() => store.get(ns)?.get(k)),
      put: (ns, k, v) =>
        Effect.sync(() => {
          ensureNs(ns).set(k, v)
        }),
      createIfAbsent: (ns, k, v) =>
        Effect.sync(() => {
          const m = ensureNs(ns)
          if (m.has(k)) return false
          m.set(k, v)
          return true
        }),
      compareAndSwap: (ns, k, exp, next) =>
        Effect.sync(() => {
          const m = ensureNs(ns)
          if (m.get(k) !== exp) return false
          m.set(k, next)
          return true
        }),
      del: (ns, k) =>
        Effect.sync(() => {
          store.get(ns)?.delete(k)
        }),
      list: (ns, prefix) =>
        Effect.sync(() => {
          const m = store.get(ns)
          if (!m) return []
          return Array.from(m.entries())
            .filter(([k]) => (prefix === undefined ? true : k.startsWith(prefix)))
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, v]) => v)
        }),
    }
  }),
)

export function MetadataStoreSql(executor: SqlExecutor): Layer.Layer<MetadataStore> {
  return Layer.succeed(MetadataStore, {
    atomic: (transaction) => Effect.tryPromise({
      try: () => executor.atomic(transaction),
      catch: () => new HubStorageError({ operation: "metadata.sql.atomic", message: "Atomic metadata transaction failed" }),
    }),
    get: (namespace, key) =>
      Effect.tryPromise({
        try: () => executor.get(namespace, key),
        catch: (cause) =>
          new HubStorageError({ operation: "metadata.sql.get", message: String(cause), cause }),
      }),
    put: (namespace, key, valueJson) =>
      Effect.tryPromise({
        try: () => executor.put(namespace, key, valueJson),
        catch: (cause) =>
          new HubStorageError({ operation: "metadata.sql.put", message: String(cause), cause }),
      }),
    createIfAbsent: (namespace, key, valueJson) =>
      Effect.tryPromise({
        try: () => executor.createIfAbsent(namespace, key, valueJson),
        catch: (cause) =>
          new HubStorageError({
            operation: "metadata.sql.createIfAbsent",
            message: String(cause),
            cause,
          }),
      }),
    compareAndSwap: (namespace, key, expectedJson, nextJson) =>
      Effect.tryPromise({
        try: () => executor.compareAndSwap(namespace, key, expectedJson, nextJson),
        catch: (cause) =>
          new HubStorageError({ operation: "metadata.sql.cas", message: String(cause), cause }),
      }),
    del: (namespace, key) =>
      Effect.tryPromise({
        try: () => executor.del(namespace, key),
        catch: (cause) =>
          new HubStorageError({ operation: "metadata.sql.del", message: String(cause), cause }),
      }),
    list: (namespace, prefix) =>
      Effect.tryPromise({
        try: () => executor.list(namespace, prefix),
        catch: (cause) =>
          new HubStorageError({ operation: "metadata.sql.list", message: String(cause), cause }),
      }),
  })
}
