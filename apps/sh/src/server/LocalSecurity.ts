/**
 * What the local server trusts: its signing secret, the names it answers to, and
 * what a sandbox shell may inherit. A signed-in person gets a shell on this
 * machine, so every check here fails closed.
 */
import { randomBytes } from "node:crypto"
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { isIP } from "node:net"
import { join } from "node:path"

/** Largest request the local server buffers. Hub routes apply their own smaller limits. */
export const MAX_LOCAL_BODY_BYTES = 32 * 1024 * 1024

export class LocalRequestError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const bareHost = (hostname: string): string => hostname.toLowerCase().replace(/^\[|\]$/g, "")

export const isLoopbackHost = (hostname: string): boolean => {
  const host = bareHost(hostname)
  return host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."))
}

/** Create the signing secret once, then reuse it so sessions survive a restart. */
export const localSessionSecret = (dataDir: string): string => {
  const path = join(dataDir, "session-secret")
  try {
    writeFileSync(path, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
  // The default data directory sits in a shared temporary directory. A file
  // another user planted or can read would let them sign sessions.
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const { uid, mode } = fstatSync(file)
    const secret = readFileSync(file, "utf8").trim()
    if ((process.getuid && uid !== process.getuid()) || (mode & 0o077) !== 0 || secret.length < 32) {
      throw new Error(`${path} is not a private session secret. Delete it and restart, or set SESSION_SECRET.`)
    }
    return secret
  } finally { closeSync(file) }
}

/** An address other machines can reach needs a chosen secret and real sign-in. */
export const requireSafeBind = (host: string, options: { readonly explicitSecret: boolean; readonly devLogin: boolean }): void => {
  if (isLoopbackHost(host)) return
  if (!options.explicitSecret) throw new Error(`HOST=${host} is reachable from other machines. Set SESSION_SECRET to a private value first.`)
  if (options.devLogin) throw new Error(`HOST=${host} is reachable from other machines. AUTH_DEV_MODE lets anyone sign in, so unset it first.`)
}

/** A comma-separated setting, as names to compare with `Host`. */
export const hostNames = (setting: string): ReadonlySet<string> =>
  new Set(setting.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean))

/** DNS rebinding needs a DNS name, so loopback names and IP addresses are safe. */
export const isAllowedHost = (hostname: string, allowed: ReadonlySet<string>): boolean => {
  const host = bareHost(hostname)
  return isLoopbackHost(host) || isIP(host) !== 0 || allowed.has(host)
}

/** A terminal socket may come from this server's own page, a loopback dev server, or a client without a page. */
export const isAllowedOrigin = (origin: string | undefined, requestHost: string): boolean => {
  if (origin === undefined) return true
  try {
    const url = new URL(origin)
    return url.host === requestHost || isLoopbackHost(url.hostname)
  } catch { return false }
}

const inherited = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TZ", "TMPDIR", "TERM", "COLORTERM"])

/** The server's own environment holds its secrets. A sandbox shell gets only what a login shell needs. */
export const sandboxEnvironment = (source: NodeJS.ProcessEnv, extra: Readonly<Record<string, string>>): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(source).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && (inherited.has(entry[0]) || entry[0].startsWith("LC_")))),
  ...extra,
})
