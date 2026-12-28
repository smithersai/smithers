import * as NodeFs from "node:fs"
import * as Fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"

/**
 * Runs `body` with one `node:fs/promises` function replaced for every module,
 * and puts the real one back however it ends. For failures and races no real
 * filesystem produces on demand; prefer a real fault where there is one.
 */
export const withFsPromise = async <
  Name extends "lstat" | "link" | "open" | "readFile" | "readdir" | "realpath" | "stat",
  A
>(
  name: Name,
  replace: (real: (typeof Fs)[Name]) => (typeof Fs)[Name],
  body: () => Promise<A>
): Promise<A> => {
  const real = NodeFs.promises[name]
  Object.assign(NodeFs.promises, { [name]: replace(real as (typeof Fs)[Name]) })
  syncBuiltinESMExports()
  try {
    return await body()
  } finally {
    Object.assign(NodeFs.promises, { [name]: real })
    syncBuiltinESMExports()
  }
}

/** {@link withFsPromise} for a function of `node:fs` that answers at once. */
export const withFsSync = async <Name extends "lutimesSync", A>(
  name: Name,
  replace: (real: (typeof NodeFs)[Name]) => (typeof NodeFs)[Name],
  body: () => Promise<A>
): Promise<A> => {
  const builtin = process.getBuiltinModule("node:fs")
  const real = builtin[name]
  Object.assign(builtin, { [name]: replace(real) })
  syncBuiltinESMExports()
  try {
    return await body()
  } finally {
    Object.assign(builtin, { [name]: real })
    syncBuiltinESMExports()
  }
}

/** Runs `body` as a host with no user ids does, which is how Windows answers. */
export const withoutUserIds = async <A>(body: () => Promise<A>): Promise<A> => {
  const real = Object.getOwnPropertyDescriptor(process, "getuid")!
  Object.defineProperty(process, "getuid", { ...real, value: undefined })
  try {
    return await body()
  } finally {
    Object.defineProperty(process, "getuid", real)
  }
}
