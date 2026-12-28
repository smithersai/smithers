/**
 * The portable pack bundle: one JSON file holding a pack manifest, its Markdown
 * flows and their JSON fixtures.
 *
 * A bundle is someone else's text. Its paths are an allow-list rather than a
 * deny-list, so it cannot carry a module, a script or a dependency manifest,
 * and nothing in it is ever imported. The digest says whether these are the
 * bytes a person reviewed. It does not say who wrote them.
 *
 * @since 1.0.0
 */

import { Pack } from "@smthrs/registry"
import { Effect, Schema } from "effect"
import * as CliError from "../CliError.ts"
import { packageVersion } from "../Version.ts"

/**
 * The largest bundle, and the largest kept pack, in bytes.
 * @since 1.0.0
 * @private
 */
export const maximumBytes = 1024 * 1024

/**
 * The most files one pack holds.
 * @since 1.0.0
 * @private
 */
export const maximumFiles = 64

/** The one flow directory a bundle's manifest names. */
const flowsRoot = "flows"
const segment = "[A-Za-z0-9][A-Za-z0-9_-]*"
const flowPath = new RegExp(`^${flowsRoot}/((?:${segment}/)*${segment})/flow\\.mdx$`)
const fixturePath = new RegExp(`^${flowsRoot}/((?:${segment}/)*${segment})/fixtures/${segment}\\.json$`)
const packName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Validated pack contents and their content address.
 * @since 1.0.0
 * @private
 */
export interface Bundle {
  readonly manifest: Pack.Manifest
  readonly files: ReadonlyArray<Pack.File>
  readonly digest: string
}

const Document = Schema.Struct({
  format: Schema.Literal("smithers-pack"),
  formatVersion: Schema.Literal(1),
  manifest: Pack.Manifest,
  files: Schema.Array(Schema.Struct({ path: Schema.String, contents: Schema.String })),
  digest: Schema.String
})

/**
 * Refuses pack contents without echoing them.
 * @since 1.0.0
 * @private
 */
export const refuse = (code: string, message: string): CliError.Refused =>
  new CliError.Refused({ fault: "user", code, message })

const invalid = (message: string) => refuse("invalid_pack", message)

/**
 * Whether a pack may use this name, which becomes its directory.
 * @since 1.0.0
 * @private
 */
export const isName = (name: string): boolean => name.length <= 64 && packName.test(name)

/**
 * The flow a pack path declares, or `undefined` for any other path.
 * @since 1.0.0
 * @private
 */
export const flowOf = (path: string): string | undefined => flowPath.exec(path)?.[1]

/**
 * The flow a fixture path belongs to, or `undefined` for any other path.
 * @since 1.0.0
 * @private
 */
export const fixtureOf = (path: string): string | undefined => fixturePath.exec(path)?.[1]

/**
 * The manifest `pack share` writes: this release line, one flow directory.
 * @since 1.0.0
 * @private
 */
export const manifest = (name: string, version: string): Pack.Manifest =>
  new Pack.Manifest({
    name,
    version,
    flows: [flowsRoot],
    requires: { smithers: `^${packageVersion.replace(/[-+].*$/, "")}` }
  })

const problemOf = (manifest: Pack.Manifest, files: ReadonlyArray<Pack.File>): string | undefined => {
  if (!isName(manifest.name)) return "The pack name must be 1-64 lowercase letters, numbers or single hyphens"
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(manifest.version)) return "The pack version is not readable"
  if (manifest.flows.length !== 1 || manifest.flows[0] !== flowsRoot || manifest.skills !== undefined) {
    return `The pack manifest must declare exactly one flow directory, "${flowsRoot}"`
  }
  if (files.length > maximumFiles) return `The pack holds more than ${maximumFiles} files`
  if (files.reduce((total, file) => total + Buffer.byteLength(file.contents), 0) > maximumBytes) {
    return `The pack holds more than ${maximumBytes} bytes`
  }
  const flows = new Set(files.flatMap((file) => flowOf(file.path) ?? []))
  if (flows.size === 0) return "The pack holds no Markdown flow"
  // A case-insensitive disk would let the second of two such paths replace the first.
  const seen = new Set<string>()
  for (const { contents, path } of files) {
    if (seen.has(path.toLowerCase())) return `The pack repeats the path ${JSON.stringify(path)}`
    seen.add(path.toLowerCase())
    if (flowOf(path) !== undefined) continue
    const owner = fixtureOf(path)
    if (owner === undefined || !flows.has(owner)) {
      return `The pack holds ${JSON.stringify(path)}. Only flows/<name>/flow.mdx and its fixtures/*.json are allowed`
    }
    try {
      JSON.parse(contents)
    } catch {
      return `The fixture ${JSON.stringify(path)} is not valid JSON`
    }
  }
  return undefined
}

/**
 * Validates pack contents and measures them.
 * @since 1.0.0
 * @private
 */
export const make = (
  manifest: Pack.Manifest,
  files: ReadonlyArray<Pack.File>
): Effect.Effect<Bundle, CliError.Refused> =>
  Effect.suspend(() => {
    const problem = problemOf(manifest, files)
    if (problem !== undefined) return Effect.fail(invalid(problem))
    const sorted = [...files].sort((left, right) => left.path < right.path ? -1 : 1)
    return Effect.succeed({ manifest, files: sorted, digest: Pack.digest(manifest, sorted) })
  })

/**
 * Reads a manifest, refusing any key the digest would not cover.
 * @since 1.0.0
 * @private
 */
export const decodeManifest = (text: string): Effect.Effect<Pack.Manifest, CliError.Refused> =>
  Effect.try(() => JSON.parse(text) as unknown).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Pack.Manifest, { onExcessProperty: "error" })),
    Effect.mapError(() => invalid("The pack manifest is not valid"))
  )

/**
 * Reads a bundle and refuses one whose recorded digest is not its contents'.
 * @since 1.0.0
 * @private
 */
export const decode = (text: string): Effect.Effect<Bundle, CliError.Refused> =>
  Effect.gen(function*() {
    const document = yield* Effect.try(() => JSON.parse(text) as unknown).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Document, { onExcessProperty: "error" })),
      Effect.mapError(() => invalid("The file is not a Smithers pack bundle (format smithers-pack, version 1)"))
    )
    const bundle = yield* make(document.manifest, document.files)
    if (bundle.digest !== document.digest) {
      return yield* Effect.fail(
        refuse(
          "pack_digest_mismatch",
          `The pack's contents do not match its recorded digest, so the file was changed after it was shared. ` +
            `Recorded ${document.digest}, measured ${bundle.digest}`
        )
      )
    }
    return bundle
  })

/**
 * The bundle file's text.
 * @since 1.0.0
 * @private
 */
export const encode = ({ digest, files, manifest }: Bundle): string =>
  `${
    JSON.stringify(
      {
        format: "smithers-pack",
        formatVersion: 1,
        manifest: {
          name: manifest.name,
          version: manifest.version,
          flows: manifest.flows,
          ...(manifest.requires === undefined ? {} : { requires: manifest.requires })
        },
        files: files.map(({ contents, path }) => ({ path, contents })),
        digest
      },
      null,
      2
    )
  }\n`

/**
 * Whether this runtime is inside the range the pack declares.
 * @since 1.0.0
 * @private
 */
export const isCompatible = ({ manifest }: Bundle): boolean =>
  manifest.requires === undefined || Pack.compatible(manifest.requires.smithers, packageVersion)
