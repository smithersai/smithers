/**
 * The MCP bearer tokens `smthrs mcp login` keeps on disk, one per origin and
 * repository, in one `0600` file.
 * @since 1.0.0
 */

import * as Environment from "@smthrs/integrations/Environment"
import { randomBytes, randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import * as CliError from "../CliError.ts"
import { acquireLock, releaseLock } from "../internal/OwnerLock.ts"

/** What a Smithers MCP access token looks like.
 * @private
 * @since 1.0.0
 */
export const tokenPattern = /^sma_[0-9a-f]{64}$/

/** How long a write waits for another login's write to end. */
const lockWaitMs = 5_000

/**
 * One stored MCP bearer token entry on disk (`0600`).
 *
 * @category mcp
 * @since 1.0.0
 */
export interface StoredMcpToken {
  readonly origin: string
  readonly repo: string | null
  readonly token: string
  readonly scope: string
  readonly expiresAt: string | null
  readonly updatedAt: string
}

interface TokenStoreFile {
  readonly version: 1
  readonly tokens: Record<string, StoredMcpToken>
}

/**
 * Default path for stored MCP bearer tokens (`$XDG_CONFIG_HOME/smithers/mcp-tokens.json`).
 *
 * @category mcp
 * @since 1.0.0
 */
export const tokenStorePath = (
  env: Readonly<Record<string, string | undefined>> = Environment.ambientEnvironment()
): string => {
  const xdg = env["XDG_CONFIG_HOME"]?.trim()
  const base = xdg && xdg.length > 0 ? xdg : join(env["HOME"] ?? homedir(), ".config")
  return join(base, "smithers", "mcp-tokens.json")
}

const storeKey = (origin: string, repo: string | null): string =>
  `${origin.toLowerCase()}|${repo === null ? "*" : repo.toLowerCase()}`

/** The store at `filePath`, empty when there is none, or `undefined` for a file this version can't read. */
const readStoreFile = (filePath: string): TokenStoreFile | undefined => {
  if (!existsSync(filePath)) return { version: 1, tokens: {} }
  try {
    const text = readFileSync(filePath, "utf8")
    if (text.trim() === "") return { version: 1, tokens: {} }
    const parsed = JSON.parse(text) as { readonly version?: unknown; readonly tokens?: unknown } | null
    if (parsed === null || typeof parsed !== "object" || (parsed.version ?? 1) !== 1) return undefined
    if (parsed.tokens === null || typeof parsed.tokens !== "object" || Array.isArray(parsed.tokens)) return undefined
    return { version: 1, tokens: { ...parsed.tokens as Record<string, StoredMcpToken> } }
  } catch {
    return undefined
  }
}

const writableStore = (filePath: string): TokenStoreFile => {
  const store = readStoreFile(filePath)
  if (store !== undefined) return store
  throw new CliError.Refused({
    fault: "user",
    code: "mcp_token_store_invalid",
    message: `${filePath} is not a token file this version can read, so nothing was changed. Move it away, then run ` +
      "`smthrs mcp login` again."
  })
}

/**
 * Refuses, before anyone signs in, a token store the new token couldn't be added to.
 *
 * @category mcp
 * @since 1.0.0
 */
export const checkTokenStore = (filePath: string): void => void writableStore(filePath)

/** Runs `write` while no other process changes the store at `filePath`. */
const locked = (filePath: string, write: () => void): void => {
  const lock = `${filePath}.lock`
  const owner = `${process.pid}:${randomUUID()}`
  const deadline = Date.now() + lockWaitMs
  for (let refusal = acquireLock(lock, filePath, owner); refusal !== undefined;) {
    if (Date.now() >= deadline) {
      throw new CliError.Refused({ fault: "user", code: "mcp_token_store_busy", message: refusal.reason })
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    refusal = acquireLock(lock, filePath, owner)
  }
  try {
    write()
  } finally {
    releaseLock(lock, owner)
  }
}

/**
 * Adds one MCP token to the store, atomically, with `0700` dir and `0600` file permissions. Logins at once each keep
 * their token. A store this version can't read is refused and left as it is.
 *
 * @category mcp
 * @since 1.0.0
 */
export const writeStoredToken = (filePath: string, entry: StoredMcpToken): void => {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    // Best-effort on filesystems without POSIX chmod.
  }
  locked(filePath, () => {
    const store = writableStore(filePath)
    store.tokens[storeKey(entry.origin, entry.repo)] = entry
    const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
    try {
      writeFileSync(tempPath, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
      chmodSync(tempPath, 0o600)
      renameSync(tempPath, filePath)
    } finally {
      rmSync(tempPath, { force: true })
    }
  })
}

/**
 * The most specific unexpired token for a normalized `origin` and `repo`: the repository's own, then the origin's `*`.
 *
 * @category mcp
 * @since 1.0.0
 */
export const findStoredToken = (
  filePath: string,
  origin: string,
  repo: string | null,
  nowMs: number
): StoredMcpToken | undefined => {
  const store = readStoreFile(filePath)
  if (store === undefined) return undefined
  const candidates = repo === null
    ? [store.tokens[storeKey(origin, null)]]
    : [store.tokens[storeKey(origin, repo)], store.tokens[storeKey(origin, null)]]
  for (const entry of candidates) {
    if (!entry || typeof entry.token !== "string" || !tokenPattern.test(entry.token)) continue
    if (entry.expiresAt !== null) {
      const expiresAtMs = Date.parse(entry.expiresAt)
      if (Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs) continue
    }
    return entry
  }
  return undefined
}
