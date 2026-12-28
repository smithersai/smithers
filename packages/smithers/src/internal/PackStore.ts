/**
 * The packs a project keeps, under `.smithers/packs/<name>/`.
 *
 * Each directory holds the pack's own files, `pack.json`, and `pin.json`, which
 * records the digest a person accepted. One rename publishes all of them, so a
 * pack is never present without its pin. Every read measures the files again:
 * a pack whose bytes moved is reported and never loaded.
 *
 * The reads use `lstat` because Effect's `FileSystem.stat` follows links, and a
 * link inside a pack is a refusal rather than a file.
 *
 * @since 1.0.0
 */

import { Descriptor, type Pack } from "@smthrs/registry"
import { Effect, Schema } from "effect"
import { randomUUID } from "node:crypto"
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  type Stats,
  writeFileSync
} from "node:fs"
import { dirname, join } from "node:path"
import * as CliError from "../CliError.ts"
import * as Project from "../Project.ts"
import { packageVersion } from "../Version.ts"
import * as PackBundle from "./PackBundle.ts"

const manifestFile = "pack.json"
const pinFile = "pin.json"

const Pin = Schema.Struct({
  formatVersion: Schema.Literal(1),
  digest: Schema.String,
  /** Where the pack came from: `builtin` or the bundle's file name, never its path. */
  source: Schema.String
})

/**
 * One verified kept pack.
 * @since 1.0.0
 * @private
 */
export interface Kept extends PackBundle.Bundle {
  readonly dir: string
  readonly source: string
}

const statOf = (path: string): Stats | undefined => {
  try {
    return lstatSync(path)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw cause
  }
}

/**
 * Reads one regular file as UTF-8, refusing a link, a special file and a file
 * over the pack limit.
 * @since 1.0.0
 * @private
 */
export const readText = (path: string): string => {
  const stat = lstatSync(path)
  if (!stat.isFile()) throw PackBundle.refuse("unsafe_pack_path", `${path} is not a regular file`)
  if (stat.size > PackBundle.maximumBytes) {
    throw PackBundle.refuse("invalid_pack", `${path} is larger than ${PackBundle.maximumBytes} bytes`)
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path))
  } catch (cause) {
    if (cause instanceof TypeError) throw PackBundle.refuse("invalid_pack", `${path} is not UTF-8 text`)
    throw cause
  }
}

/** Every file under a kept pack except its two records, with pack-relative paths. */
const inventory = (dir: string): ReadonlyArray<Pack.File> => {
  const files: Array<Pack.File> = []
  const visit = (relative: string): void => {
    for (const name of readdirSync(join(dir, relative)).sort()) {
      const path = relative === "" ? name : `${relative}/${name}`
      const stat = lstatSync(join(dir, path))
      if (stat.isDirectory()) {
        visit(path)
        continue
      }
      // Finder writes this beside any folder a person opens; it is not an edit.
      if (stat.isFile() && name === ".DS_Store") continue
      if (path === manifestFile || path === pinFile) continue
      if (files.length >= PackBundle.maximumFiles) {
        throw PackBundle.refuse("invalid_pack", `${dir} holds more than ${PackBundle.maximumFiles} files`)
      }
      files.push({ path, contents: readText(join(dir, path)) })
    }
  }
  visit("")
  return files
}

const attempt = <A>(description: string, body: () => A): Effect.Effect<A, CliError.Refused> =>
  Effect.try({
    try: body,
    catch: (cause) =>
      cause instanceof CliError.Refused
        ? cause
        : new CliError.Refused({
          fault: "infra",
          code: "pack_io_failed",
          message: `${description}: ${(cause as NodeJS.ErrnoException).code ?? "unknown error"}`
        })
  })

const modified = (name: string, detail: string) =>
  PackBundle.refuse(
    "pack_modified",
    `Pack ${name} is not the pack that was kept, so its flows are not loaded: ${detail}. ` +
      `Restore the files, or delete ${Project.packsDirectory("")}/${name} yourself to discard them`
  )

/** Measures one pack directory against the pin inside it. */
const verify = (name: string, dir: string): Effect.Effect<Kept, CliError.Refused> =>
  Effect.gen(function*() {
    const read = yield* attempt("Could not read the pack", () => {
      if (!lstatSync(dir).isDirectory()) throw PackBundle.refuse("unsafe_pack_path", "it is not a directory")
      return {
        manifest: readText(join(dir, manifestFile)),
        pin: readText(join(dir, pinFile)),
        files: inventory(dir)
      }
    })
    const pin = yield* Effect.try(() => JSON.parse(read.pin) as unknown).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Pin, { onExcessProperty: "error" })),
      Effect.mapError(() => PackBundle.refuse("pack_modified", "its pin is not readable"))
    )
    const bundle = yield* PackBundle.make(yield* PackBundle.decodeManifest(read.manifest), read.files)
    if (bundle.digest !== pin.digest || bundle.manifest.name !== name) {
      return yield* Effect.fail(PackBundle.refuse("pack_modified", "its contents do not match the pinned digest"))
    }
    return { ...bundle, dir, source: pin.source }
  }).pipe(Effect.mapError((cause) => modified(name, cause.message)))

/**
 * The names of the packs this project keeps. Staging directories a crash left
 * behind start with a dot and are not packs.
 * @since 1.0.0
 * @private
 */
export const names = (root: string): Effect.Effect<ReadonlyArray<string>, CliError.Refused> =>
  attempt("Could not read the kept packs", () => {
    const directory = Project.packsDirectory(root)
    for (const path of [dirname(directory), directory]) {
      const stat = statOf(path)
      if (stat === undefined) return []
      if (!stat.isDirectory()) throw PackBundle.refuse("unsafe_pack_path", `${path} must be a directory, not a link`)
    }
    return readdirSync(directory).filter((name) => PackBundle.isName(name)).sort()
  })

/**
 * Reads and verifies one kept pack.
 * @since 1.0.0
 * @private
 */
export const read = (root: string, name: string): Effect.Effect<Kept, CliError.Refused> =>
  Effect.flatMap(names(root), (kept) =>
    kept.includes(name)
      ? verify(name, join(Project.packsDirectory(root), name))
      : Effect.fail(PackBundle.refuse("pack_not_found", `This project keeps no pack named ${name}`)))

/**
 * Publishes the bundle and its pin with one rename. An existing pack of the
 * same name is never replaced.
 * @since 1.0.0
 * @private
 */
export const write = (
  root: string,
  bundle: PackBundle.Bundle,
  source: string
): Effect.Effect<void, CliError.Refused> =>
  attempt("Could not keep the pack", () => {
    const directory = Project.packsDirectory(root)
    for (const path of [dirname(directory), directory]) {
      const stat = statOf(path)
      if (stat === undefined) mkdirSync(path)
      else if (!stat.isDirectory()) {
        throw PackBundle.refuse("unsafe_pack_path", `${path} must be a directory, not a link`)
      }
    }
    const target = join(directory, bundle.manifest.name)
    const exists = () => PackBundle.refuse("pack_exists", `This project already has ${target}`)
    if (statOf(target) !== undefined) throw exists()
    const staging = join(directory, `.keep-${randomUUID()}`)
    try {
      mkdirSync(staging)
      const put = (path: string, contents: string) => {
        mkdirSync(dirname(join(staging, path)), { recursive: true })
        writeFileSync(join(staging, path), contents, { encoding: "utf8", flag: "wx" })
      }
      for (const file of bundle.files) put(file.path, file.contents)
      put(manifestFile, `${JSON.stringify(bundle.manifest, null, 2)}\n`)
      put(pinFile, `${JSON.stringify({ formatVersion: 1, digest: bundle.digest, source }, null, 2)}\n`)
      try {
        renameSync(staging, target)
      } catch (cause) {
        // Another `pack keep` published this name after the check above.
        throw statOf(target) === undefined ? cause : exists()
      }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  })

/** Removes the directories `keep` created, when nothing else is in them. */
const prune = (root: string): void => {
  const directory = Project.packsDirectory(root)
  for (const path of [directory, dirname(directory)]) {
    try {
      rmdirSync(path)
    } catch {
      return
    }
  }
}

/**
 * Deletes one unmodified kept pack. The files are measured, moved aside, and
 * measured again, so an edit that lands in between is put back, not deleted.
 * @since 1.0.0
 * @private
 */
export const remove = (root: string, name: string): Effect.Effect<Kept, CliError.Refused> =>
  Effect.gen(function*() {
    const kept = yield* read(root, name)
    const aside = join(Project.packsDirectory(root), `.remove-${randomUUID()}`)
    yield* Effect.uninterruptible(Effect.gen(function*() {
      yield* attempt("Could not remove the pack", () => renameSync(kept.dir, aside))
      yield* verify(name, aside).pipe(
        Effect.tapError(() => attempt("Could not restore the pack", () => renameSync(aside, kept.dir)))
      )
      yield* attempt("Could not remove the pack", () => {
        rmSync(aside, { recursive: true })
        prune(root)
      })
    }))
    return kept
  })

/**
 * The packs discovery loads, and one warning for each kept pack it does not.
 * One refused pack never hides the project's other flows.
 * @since 1.0.0
 * @private
 */
export const installed = (
  root: string
): Effect.Effect<{
  readonly packs: ReadonlyArray<Pack.Installed>
  readonly warnings: ReadonlyArray<Descriptor.DiscoveryWarning>
}> =>
  Effect.gen(function*() {
    const packs: Array<Pack.Installed> = []
    const warnings: Array<Descriptor.DiscoveryWarning> = []
    const warn = (path: string, message: string) =>
      warnings.push(new Descriptor.DiscoveryWarning({ code: "unreadable", path, message }))
    const directory = Project.packsDirectory(root)
    const listed = yield* Effect.result(names(root))
    if (listed._tag === "Failure") {
      warn(directory, listed.failure.message)
      return { packs, warnings }
    }
    for (const name of listed.success) {
      const kept = yield* Effect.result(read(root, name))
      if (kept._tag === "Failure") warn(join(directory, name), kept.failure.message)
      else if (!PackBundle.isCompatible(kept.success)) {
        warn(
          kept.success.dir,
          `Pack ${name} requires Smithers ${kept.success.manifest.requires?.smithers}, and this is ${packageVersion}. ` +
            "Its flows are not loaded"
        )
      } else packs.push({ manifest: kept.success.manifest, dir: kept.success.dir, origin: "installed" })
    }
    return { packs, warnings }
  })
