/**
 * Why a target whose results are reused ran again.
 *
 * A cache key answers only "same" or "different". To say what differs, the
 * inputs of the last result a target stored or replayed are kept beside the
 * cache, one short digest a file. A miss is compared with them. The record
 * only words the answer: no key holds it, and nothing is reused because of it.
 *
 * @since 1.0.0
 */

import type { FileDigest } from "@smthrs/targets/Input"
import { createHash, randomBytes } from "node:crypto"
import * as Fs from "node:fs/promises"
import * as NodePath from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import type * as Planner from "../Planner.ts"
import * as DigestIndexFile from "./DigestIndexFile.ts"
import { byCodeUnit } from "./Text.ts"

/** The format tag a kept record carries; any other tag is ignored. */
const format = "smthrs-last-inputs/1"

/** How many differences a reason names before it counts the rest. */
const named = 3

/**
 * What a plan measured of one target.
 *
 * @category models
 * @since 1.0.0
 */
export interface Measured {
  readonly label: string
  readonly key: string
  readonly keyMaterial: Planner.KeyMaterial
  /** Collected only when a record is compared or written: an unchanged target needs its key alone. */
  readonly sources: () => {
    /** Each file it reads, directly or through a group of files. */
    readonly files: ReadonlyArray<Pick<FileDigest, "path" | "digest">>
    /** Labels of the groups of files whose members are in `files`. */
    readonly groups: ReadonlySet<string>
  }
}

/** The digests of one measurement: `files` by path, `targets` by label, `parts` by what each is called in a reason. */
interface Inputs {
  readonly files: Readonly<Record<string, string>>
  readonly targets: Readonly<Record<string, string>>
  readonly parts: Readonly<Record<string, string>>
}

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value) ?? "undefined").digest("hex").slice(0, 16)

const member = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>)[name] : undefined

/** Every installed tree in a key's inputs, in the order the key holds them. */
const installedTrees = (value: unknown): ReadonlyArray<unknown> => {
  if (typeof value !== "object" || value === null) return []
  if (member(value, "_tag") === "InstalledTree") return [value]
  return Object.values(value).flatMap(installedTrees)
}

const inputsOf = ({ keyMaterial, sources }: Measured): Inputs => {
  const { files, groups } = sources()
  const { body, inputs } = keyMaterial
  const ambient = member(inputs, "ambient")
  const part = (name: string): unknown => member(inputs, name)
  const rows = part("dependencies")
  return {
    files: Object.fromEntries(files.map((file) => [file.path, (file.digest ?? "absent").slice(0, 16)])),
    targets: Object.fromEntries(
      (Array.isArray(rows) ? rows as ReadonlyArray<{ readonly label: string; readonly key: string }> : [])
        .filter((row) => !groups.has(row.label))
        .map((row) => [row.label, digest(row.key)])
    ),
    // In the order they are asked: attrs hold the digests of declared files, and an executable
    // sits in an installed tree, so each later part can differ because of an earlier one.
    parts: {
      "the lockfile": digest(member(ambient, "lockfile")),
      "an installed package tree": digest(installedTrees(inputs)),
      "Smithers": digest(member(ambient, "implementation")),
      "a tool or environment variable": digest([
        { ...(ambient as object), lockfile: null, implementation: null },
        part("toolchain"),
        part("execution"),
        keyMaterial.layers
      ]),
      "an overlay, submodule or repository": digest([part("overlays"), part("submodules"), part("repository")]),
      "its declaration": digest([body, part("attrs"), keyMaterial.capabilities])
    }
  }
}

/** What differs between two digest tables, a phrase each, in path or label order. */
const differences = (
  was: Readonly<Record<string, string>>,
  now: Readonly<Record<string, string>>
): ReadonlyArray<string> =>
  [...new Set([...Object.keys(was), ...Object.keys(now)])].sort(byCodeUnit).flatMap((name) =>
    was[name] === now[name]
      ? []
      : [`${name} ${was[name] === undefined ? "added" : now[name] === undefined ? "removed" : "changed"}`]
  )

/**
 * Where a target's last reused or stored inputs are kept:
 * `<cache directory>/plan/inputs/<digest>`. One label planned by two verbs, as
 * a check and as a rewrite, has two.
 *
 * @category records
 * @since 1.0.0
 */
export const path = (root: string, cacheDirectory: string, measured: Pick<Measured, "label" | "keyMaterial">): string =>
  NodePath.join(
    root,
    ...cacheDirectory.split("/"),
    DigestIndexFile.directory,
    "inputs",
    digest([measured.label, member(measured.keyMaterial.body, "mode")])
  )

const isTable = (value: unknown): value is Readonly<Record<string, string>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * What changed since the last result of this target that was stored or
 * replayed here, such as `src/a.ts changed`. `undefined` when no such result
 * is known, and when nothing it kept differs: the entry was removed, or the
 * key holds something no record names.
 *
 * @category records
 * @since 1.0.0
 */
export const explain = async (
  root: string,
  cacheDirectory: string,
  measured: Measured
): Promise<string | undefined> => {
  let was: Partial<Inputs> & { readonly format?: unknown }
  let now: Inputs
  try {
    const record = await Fs.readFile(path(root, cacheDirectory, measured))
    was = JSON.parse(gunzipSync(record.subarray(record.indexOf(10) + 1)).toString("utf8"))
    now = inputsOf(measured)
  } catch {
    return undefined
  }
  if (was?.format !== format || !isTable(was.files) || !isTable(was.targets) || !isTable(was.parts)) return undefined
  const found = [...differences(was.files, now.files), ...differences(was.targets, now.targets)]
  if (found.length === 0) {
    const part = Object.keys(now.parts).find((name) => was.parts![name] !== now.parts[name])
    return part === undefined ? undefined : `${part} changed`
  }
  const more = found.length - named
  return found.slice(0, named).join(", ") + (more > 0 ? ` and ${more} more` : "")
}

/**
 * Keeps what this target's stored or replayed result was made from. The key
 * comes first and as plain text, so an unchanged target reads that alone. The
 * rest is compressed: a target can read thousands of files.
 *
 * @category records
 * @since 1.0.0
 */
export const remember = async (root: string, cacheDirectory: string, measured: Measured): Promise<void> => {
  const file = path(root, cacheDirectory, measured)
  const head = Buffer.from(`${measured.key}\n`)
  const kept = await Fs.open(file, "r").catch(() => undefined)
  if (kept !== undefined) {
    const found = Buffer.alloc(head.length)
    await kept.read(found, 0, head.length, 0).finally(() => kept.close())
    if (found.equals(head)) return
  }
  await Fs.mkdir(NodePath.dirname(file), { recursive: true })
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`
  try {
    const inputs = gzipSync(JSON.stringify({ format, ...inputsOf(measured) }), { level: 1 })
    await Fs.writeFile(temporary, Buffer.concat([head, inputs]), { flag: "wx" })
    await Fs.rename(temporary, file)
  } catch (cause) {
    await Fs.rm(temporary, { force: true })
    throw cause
  }
}
