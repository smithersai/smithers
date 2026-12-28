/**
 * The host reads the detection table shares.
 *
 * Internal: `./internal/*` is not part of the package's export map.
 *
 * @since 0.1.0
 */

import type { HarnessHost } from "../HarnessHost.ts"
import { type PortablePath, posix, win32 } from "./PortablePath.ts"

/** A home only Windows writes: a drive with a separator, or a backslash UNC prefix. */
const WINDOWS_HOME = /^[A-Za-z]:[/\\]|^\\\\/

/**
 * Path rules for the injected host.
 *
 * A caller that omits `platform` gets the rules its `home` is written in: a
 * drive or backslash UNC home selects Windows rules, anything else POSIX.
 * The package reads no runtime global to decide.
 *
 * @category internal
 * @since 0.1.0
 */
export const hostPath = (
  host: { readonly platform?: string | undefined; readonly home?: string | undefined }
): PortablePath =>
  (host.platform ?? (host.home !== undefined && WINDOWS_HOME.test(host.home) ? "win32" : "posix")) === "win32"
    ? win32
    : posix

/**
 * Whether a path is independent of the current directory and, on Windows,
 * the current drive. Windows paths require a drive or a complete UNC share.
 *
 * @category internal
 * @since 0.1.0
 */
export const isAbsoluteHostPath = (
  host: { readonly platform?: string | undefined; readonly home?: string | undefined },
  path: string
): boolean => {
  const paths = hostPath(host)
  return paths.isAbsolute(path)
    && (paths === posix || /^[A-Za-z]:[/\\]|^[/\\]{2}[^/\\]+[/\\][^/\\]+/.test(path))
}

/**
 * A JSON object at `path`, or null when the file is missing, unreadable, or not an object.
 *
 * @category internal
 * @since 0.1.0
 */
export const readJson = (host: HarnessHost, path: string): Record<string, unknown> | null => {
  const text = host.readText(path)
  if (text === null) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * Any JSON value at `path` — an array of credentials counts — or null.
 *
 * @category internal
 * @since 0.1.0
 */
export const readJsonAny = (host: HarnessHost, path: string): unknown => {
  const text = host.readText(path)
  if (text === null) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/**
 * A string with something in it; an empty or blank value is not a credential.
 *
 * @category internal
 * @since 0.1.0
 */
export const nonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

/**
 * True when the JSON value holds at least one non-empty string anywhere below.
 *
 * @category internal
 * @since 0.1.0
 */
export const hasNonEmptyStringDeep = (value: unknown, depth = 0): boolean => {
  if (depth > 8) return false
  if (nonEmptyString(value)) return true
  if (Array.isArray(value)) return value.some((entry) => hasNonEmptyStringDeep(entry, depth + 1))
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((entry) => hasNonEmptyStringDeep(entry, depth + 1))
  }
  return false
}

/**
 * The first of `names` set to a non-empty value in `env`, as the variable's name.
 *
 * @category internal
 * @since 0.1.0
 */
export const firstEnv = (env: HarnessHost["env"], names: ReadonlyArray<string>): string | undefined =>
  names.find((name) => nonEmptyString(env[name]))

/**
 * An absolute directory an env var may override (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`), else the fallback.
 *
 * @category internal
 * @since 0.1.0
 */
export const envDir = (host: HarnessHost, name: string, fallback: string): string => {
  const value = host.env[name]
  return nonEmptyString(value) && isAbsoluteHostPath(host, value) ? hostPath(host).resolve(value) : fallback
}

/**
 * `~/x` for a path below home, so a label stays short.
 *
 * @category internal
 * @since 0.1.0
 */
export const tilde = (host: HarnessHost, path: string): string => {
  const { resolve, sep } = hostPath(host)
  // `join` already normalized `path`, so compare it with the normalized home.
  const home = resolve(host.home)
  return path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path
}
