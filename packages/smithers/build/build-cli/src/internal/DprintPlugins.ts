/**
 * The dprint plugins a format check loads: pinned by its configuration,
 * fetched and verified by the build, never by dprint.
 *
 * A dprint configuration pins each remote plugin as `<url>@<sha256>`, the
 * sha256 of the `.wasm` file the URL serves. Left to itself, dprint downloads
 * a plugin the first time a check runs on a host, which a confined run, with
 * no network, cannot do; and it compiles the file to native code that differs
 * from host to host, so a key holding those bytes would never match another
 * host's. So the planner reads the pins from the configuration and fills them
 * into the check's `plugins`, and before the check runs the build fetches each
 * pinned file itself into `<cache directory>/dprint-plugins/<sha256>.wasm`,
 * keeping it only when its bytes hash to the pin. The check loads those files
 * with `--plugins`, so dprint opens no connection. Its key holds the pins,
 * which are the same on every host.
 *
 * No program but the build's own fetch reaches the network for a format
 * check, and no plugin is kept, shown to a run or loaded unless its bytes hash
 * to the pin the declared configuration names. A configuration that extends
 * another, one that is not plain JSON, and a plugin that is not a remote
 * `.wasm` pinned by its checksum each leave the check's result unreused, with
 * the reason.
 *
 * @since 1.0.0
 */

import * as Dprint from "@smthrs/targets/Dprint"
import type * as HttpClient from "effect/http/HttpClient"
import type * as Layer from "effect/Layer"
import { createHash } from "node:crypto"
import * as NodeFs from "node:fs"
import * as NodePath from "node:path"
import * as FetchExecutor from "./rules/FetchExecutor.ts"

/** A remote plugin pinned by its checksum, as `dprint.json` names one. */
const pinned = /^(https:\/\/[^@\s]+\.wasm)@([0-9a-f]{64})$/

/**
 * The plugins the configuration at `config` pins, in the order it names them,
 * or why they cannot be read from it.
 *
 * @category planning
 * @since 1.0.0
 */
export const pins = (config: string): ReadonlyArray<Dprint.Plugin> | string => {
  let parsed: { readonly extends?: unknown; readonly plugins?: unknown }
  try {
    parsed = JSON.parse(NodeFs.readFileSync(config, "utf8"))
  } catch {
    return `the dprint configuration ${config} is not plain JSON, so the plugins it names cannot be read`
  }
  if (parsed.extends !== undefined) {
    return "the dprint configuration extends another, whose plugins no key covers"
  }
  const plugins = parsed.plugins ?? []
  if (!Array.isArray(plugins)) return "a dprint plugin is not a remote .wasm pinned by its checksum"
  const found: Array<Dprint.Plugin> = []
  for (const plugin of plugins) {
    const match = typeof plugin === "string" ? pinned.exec(plugin) : null
    if (match === null) return "a dprint plugin is not a remote .wasm pinned by its checksum"
    found.push({ url: match[1]!, sha256: match[2]! })
  }
  return found
}

/**
 * The file a verified plugin is kept in: `<cache directory>/dprint-plugins/<sha256>.wasm`,
 * resolved against the workspace root.
 *
 * @category resolution
 * @since 1.0.0
 */
export const file = (root: string, cacheDirectory: string, sha256: string): string =>
  NodePath.resolve(root, cacheDirectory, Dprint.pluginDirectory, `${sha256}.wasm`)

/** File digests by status, so a build of many format checks hashes each plugin once. */
const remembered = new Map<string, string>()

const fileDigest = (path: string): string | undefined => {
  let status: NodeFs.BigIntStats
  try {
    status = NodeFs.statSync(path, { bigint: true })
  } catch {
    return undefined
  }
  if (!status.isFile()) return undefined
  const key = `${path}\0${status.dev}\0${status.ino}\0${status.size}\0${status.mtimeNs}\0${status.ctimeNs}`
  const known = remembered.get(key)
  if (known !== undefined) return known
  const digest = createHash("sha256").update(NodeFs.readFileSync(path)).digest("hex")
  remembered.set(key, digest)
  return digest
}

/** Fetches in flight, by kept file: concurrent checks that pin one plugin share its download. */
const inFlight = new Map<string, Promise<void>>()

/**
 * Makes sure every plugin is kept, verified, where {@link file} names it.
 *
 * A kept file whose bytes hash to its pin is used as it is. Any other file
 * there is removed, and the plugin is fetched again through the build's own
 * HTTP client (the egress proxy the environment names, https only, bounded
 * in size and time), written aside and renamed into place only after its
 * sha256 matches the pin. A fetch that fails or a digest that does not match
 * rejects with the reason and leaves no file behind.
 *
 * @category execution
 * @since 1.0.0
 */
export const ensure = async (options: {
  readonly root: string
  readonly cacheDirectory: string
  readonly plugins: ReadonlyArray<Dprint.Plugin>
  readonly signal?: AbortSignal | undefined
  /** Internal test seam; production fetches use the egress client for `process.env`. */
  readonly transport?: Layer.Layer<HttpClient.HttpClient> | undefined
}): Promise<void> => {
  const directory = NodePath.resolve(options.root, options.cacheDirectory)
  await Promise.all(options.plugins.map((plugin) => {
    const kept = file(options.root, options.cacheDirectory, plugin.sha256)
    if (fileDigest(kept) === plugin.sha256) return Promise.resolve()
    const running = inFlight.get(kept)
    if (running !== undefined) return running
    const fetched = (async () => {
      NodeFs.rmSync(kept, { force: true })
      NodeFs.mkdirSync(NodePath.dirname(kept), { recursive: true })
      await FetchExecutor.download({
        root: directory,
        url: plugin.url,
        sha256: plugin.sha256,
        outFile: `${Dprint.pluginDirectory}/${plugin.sha256}.wasm`,
        signal: options.signal,
        transport: options.transport
      })
    })().finally(() => inFlight.delete(kept))
    inFlight.set(kept, fetched)
    return fetched
  }))
}
