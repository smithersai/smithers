/**
 * Workflow packs a project can inspect, try, keep, share and remove.
 *
 * A pack is Markdown flows, their JSON fixtures and a manifest, carried in one
 * local JSON file. Nothing here runs a flow, calls a model, imports a file from
 * a pack or uses the network. Trying a pack renders its prompt through the same
 * registry `smthrs flow start` uses. Keeping one is a person's decision, bound
 * to the digest of the bytes they were shown.
 *
 * @since 1.0.0
 */

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Redaction from "@smthrs/journal/Redaction"
import { type Descriptor, Discovery, MarkdownFlow, Registry } from "@smthrs/registry"
import { Effect, Option, Schema, type Scope } from "effect"
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import * as CliError from "./CliError.ts"
import * as BuiltinPacks from "./internal/BuiltinPacks.ts"
import * as PackBundle from "./internal/PackBundle.ts"
import * as PackStore from "./internal/PackStore.ts"
import * as Project from "./Project.ts"
import * as Ui from "./Ui.ts"
import { packageVersion } from "./Version.ts"

/**
 * Where a pack came from. `label` is the bundle's file name, never its path.
 * @category models
 * @since 1.0.0
 */
export interface Source {
  readonly kind: "builtin" | "file" | "kept"
  readonly label: string
}

/**
 * One flow a pack holds, with the authority a run of it would ask for.
 * @category models
 * @since 1.0.0
 */
export interface Flow {
  readonly name: string
  readonly description: string
  /** Capabilities the flow declares. A flow that declares none gets none. */
  readonly capabilities: ReadonlyArray<string>
  /** Other flows it may call. */
  readonly flows: ReadonlyArray<string>
  readonly model?: Descriptor.ModelSelection
  /** Pack-relative example inputs. */
  readonly fixtures: ReadonlyArray<string>
}

/**
 * Everything a person needs to decide whether to keep a pack.
 * @category models
 * @since 1.0.0
 */
export interface Inspection {
  readonly name: string
  readonly version: string
  readonly source: Source
  /** Says whether the bytes changed. It does not say who wrote them. */
  readonly digest: string
  readonly requires?: string
  readonly runtime: string
  readonly compatible: boolean
  readonly flows: ReadonlyArray<Flow>
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: number }>
  readonly warnings: ReadonlyArray<string>
  /** Why this pack cannot be kept; empty when it can. */
  readonly problems: ReadonlyArray<string>
}

/** Where names and relative paths in one invocation resolve. */
interface Location {
  readonly root: string
  readonly cwd: string
}

interface Opened {
  readonly bundle: PackBundle.Bundle
  readonly source: Source
}

const refused = PackBundle.refuse

const isFileSpec = (spec: string): boolean => spec.endsWith(".json") || spec.includes("/") || spec.includes(sep)

const openFile = (spec: string, cwd: string): Effect.Effect<Opened, CliError.Refused> =>
  Effect.gen(function*() {
    const path = resolve(cwd, spec)
    const text = yield* Effect.try({
      // The person named this path, so a link to a bundle is followed once here.
      try: () => PackStore.readText(realpathSync(path)),
      catch: (cause) =>
        cause instanceof CliError.Refused ? cause : refused("pack_not_found", `Could not read a pack at ${path}`)
    })
    return { bundle: yield* PackBundle.decode(text), source: { kind: "file" as const, label: basename(path) } }
  })

const openBuiltin = (name: string): Effect.Effect<Opened | undefined> =>
  Effect.map(BuiltinPacks.all, (packs) => {
    const bundle = packs.get(name)
    return bundle === undefined ? undefined : { bundle, source: { kind: "builtin" as const, label: name } }
  })

const unknownPack = (name: string) =>
  refused("pack_not_found", `No pack named ${name}. Run smthrs pack list, or pass the path of a pack file`)

/** A bundle file, else a pack this project keeps, else a built-in. */
const open = (spec: string, { cwd, root }: Location): Effect.Effect<Opened, CliError.Refused> =>
  Effect.gen(function*() {
    if (isFileSpec(spec)) return yield* openFile(spec, cwd)
    if ((yield* PackStore.names(root)).includes(spec)) {
      return { bundle: yield* PackStore.read(root, spec), source: { kind: "kept" as const, label: spec } }
    }
    const builtin = yield* openBuiltin(spec)
    return builtin ?? (yield* Effect.fail(unknownPack(spec)))
  })

interface Scanned {
  readonly registry: Registry.Registry
  readonly descriptors: ReadonlyArray<Descriptor.FlowDescriptor>
  readonly warnings: ReadonlyArray<string>
  /** Replaces the temporary directory, which means nothing once this returns. */
  readonly portable: (text: string) => string
}

/**
 * Discovers a bundle's flows with the real registry, from a private copy that
 * is deleted with the scope. Discovery reads Markdown and imports nothing.
 */
const scan = (bundle: PackBundle.Bundle): Effect.Effect<Scanned, CliError.Refused, Scope.Scope> =>
  Effect.gen(function*() {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "smthrs-pack-")))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true }))
    )
    const registry = yield* Effect.suspend(() => {
      for (const file of bundle.files) {
        mkdirSync(dirname(join(directory, file.path)), { recursive: true })
        writeFileSync(join(directory, file.path), file.contents, { encoding: "utf8", flag: "wx" })
      }
      return Registry.make({
        sources: [],
        packs: {
          // Compatibility is reported by the caller, so an incompatible pack can still be read.
          installed: [{
            manifest: PackBundle.manifest(bundle.manifest.name, bundle.manifest.version),
            dir: directory,
            origin: "installed"
          }],
          runtimeVersion: packageVersion
        }
      })
    }).pipe(
      Effect.provide(Discovery.layer),
      Effect.provide(NodeServices.layer),
      Effect.mapError((cause) => refused("invalid_pack", `The pack's flows could not be read: ${cause.message}`))
    )
    const portable = (text: string) => text.replaceAll(directory, `pack:${bundle.manifest.name}`)
    const warnings = (yield* registry.warnings()).map((warning) => portable(warning.message))
    const descriptors = yield* registry.list()
    const declared = bundle.files.flatMap((file) => PackBundle.flowOf(file.path) ?? [])
    const missing = declared.filter((name) => !descriptors.some((entry) => entry.name === name))
    if (missing.length > 0) {
      return yield* Effect.fail(
        refused("invalid_pack", `The pack's flow ${missing.join(", ")} is not valid: ${warnings.join("; ")}`)
      )
    }
    return { registry, descriptors, warnings, portable }
  })

const incompatible = ({ manifest }: PackBundle.Bundle): string =>
  `It requires Smithers ${manifest.requires?.smithers}, and this is ${packageVersion}`

const describe = ({ bundle, source }: Opened, { descriptors, warnings }: Scanned): Inspection => {
  const { digest, files, manifest } = bundle
  const compatible = PackBundle.isCompatible(bundle)
  return {
    name: manifest.name,
    version: manifest.version,
    source,
    digest,
    ...(manifest.requires === undefined ? {} : { requires: manifest.requires.smithers }),
    runtime: packageVersion,
    compatible,
    flows: descriptors.map((entry) => ({
      name: entry.name,
      description: entry.description,
      capabilities: entry.capabilities,
      flows: entry.flows,
      ...(Option.isNone(entry.model) ? {} : { model: entry.model.value }),
      fixtures: files.filter((file) => PackBundle.fixtureOf(file.path) === entry.name).map((file) => file.path)
    })),
    files: files.map((file) => ({ path: file.path, bytes: Buffer.byteLength(file.contents) })),
    warnings,
    problems: [
      ...(compatible ? [] : [incompatible(bundle)]),
      // `*` and `*:…` grant every action, which no reviewer can read as a list.
      ...descriptors.filter((entry) => entry.capabilities.some((capability) => capability.startsWith("*")))
        .map((entry) => `Flow ${entry.name} asks for every capability. A pack must name the ones it needs`)
    ]
  }
}

/**
 * Reads a pack without keeping or running it.
 * @category constructors
 * @since 1.0.0
 */
export const inspect = (spec: string, location: Location): Effect.Effect<Inspection, CliError.Refused> =>
  Effect.scoped(Effect.gen(function*() {
    const opened = yield* open(spec, location)
    return describe(opened, yield* scan(opened.bundle))
  }))

/**
 * One pack in {@link list}. A kept pack whose files changed is `modified`, and
 * its flows are not loaded.
 * @category models
 * @since 1.0.0
 */
export interface Listed {
  readonly name: string
  readonly state: "builtin" | "kept" | "modified"
  readonly version?: string
  readonly digest?: string
  readonly source?: string
  readonly flows: ReadonlyArray<string>
  readonly problem?: string
}

/**
 * The packs this project keeps, then the built-in ones it does not.
 * @category constructors
 * @since 1.0.0
 */
export const list = (root: string): Effect.Effect<{ readonly packs: ReadonlyArray<Listed> }, CliError.Refused> =>
  Effect.gen(function*() {
    const flowsOf = (bundle: PackBundle.Bundle) => bundle.files.flatMap((file) => PackBundle.flowOf(file.path) ?? [])
    const kept = yield* Effect.forEach(
      yield* PackStore.names(root),
      (name) =>
        PackStore.read(root, name).pipe(Effect.match({
          onFailure: (cause): Listed => ({ name, state: "modified", flows: [], problem: cause.message }),
          onSuccess: (pack): Listed => ({
            name,
            state: "kept",
            version: pack.manifest.version,
            digest: pack.digest,
            source: pack.source,
            flows: flowsOf(pack)
          })
        }))
    )
    const builtin = [...(yield* BuiltinPacks.all)].map(([name, bundle]): Listed => ({
      name,
      state: "builtin",
      version: bundle.manifest.version,
      digest: bundle.digest,
      flows: flowsOf(bundle)
    }))
    return { packs: [...kept, ...builtin.filter((pack) => !kept.some((entry) => entry.name === pack.name))] }
  })

/**
 * What a trial rendered. `modelCalled` is always `false`: this is the prompt a
 * run would send, not an answer.
 * @category models
 * @since 1.0.0
 */
export interface Trial {
  readonly pack: string
  readonly flow: string
  readonly digest: string
  readonly source: Source
  readonly input: MarkdownFlow.Input
  /** Whether `input` is the pack's own example rather than `--data`. */
  readonly example: boolean
  readonly prompt: string
  readonly modelCalled: false
  readonly kept: boolean
}

const decodeInput = Schema.decodeUnknownOption(MarkdownFlow.Input, { onExcessProperty: "error" })
const Example = Schema.Union([Schema.Struct({ input: MarkdownFlow.Input }), MarkdownFlow.Input])
const decodeExample = Schema.decodeUnknownOption(Example)

const parseData = (data: string): Effect.Effect<MarkdownFlow.Input, CliError.UsageError> =>
  Effect.try(() => JSON.parse(data) as unknown).pipe(
    Effect.flatMap((value) => Effect.fromOption(decodeInput(value))),
    Effect.mapError(() =>
      new CliError.UsageError({ message: `--data must be a JSON object like {"args":"text for the flow"}` })
    )
  )

const exampleOf = (bundle: PackBundle.Bundle, flow: string): MarkdownFlow.Input | undefined => {
  for (const file of bundle.files) {
    if (PackBundle.fixtureOf(file.path) !== flow) continue
    const example = decodeExample(JSON.parse(file.contents))
    if (Option.isSome(example)) return "input" in example.value ? example.value.input : example.value
  }
  return undefined
}

/**
 * Renders one flow of a pack with its example, or with `data`, and leaves
 * nothing behind.
 * @category constructors
 * @since 1.0.0
 */
export const trial = (
  spec: string,
  options: Location & { readonly flow?: string | undefined; readonly data?: string | undefined }
): Effect.Effect<Trial, CliError.Refused | CliError.UsageError> =>
  Effect.scoped(Effect.gen(function*() {
    const { bundle, source } = yield* open(spec, options)
    if (!PackBundle.isCompatible(bundle)) {
      return yield* Effect.fail(refused("pack_incompatible", `Pack not tried. ${incompatible(bundle)}`))
    }
    const { descriptors, portable, registry } = yield* scan(bundle)
    const names = descriptors.map((entry) => entry.name)
    const flow = options.flow ?? (names.length === 1 ? names[0]! : undefined)
    if (flow === undefined || !names.includes(flow)) {
      return yield* Effect.fail(
        new CliError.UsageError({ message: `Choose one flow with --flow: ${names.join(", ")}` })
      )
    }
    const input = options.data === undefined ? exampleOf(bundle, flow) : yield* parseData(options.data)
    if (input === undefined) {
      return yield* Effect.fail(
        new CliError.UsageError({ message: `Flow ${flow} has no example input. Pass --data '{"args":"…"}'` })
      )
    }
    const prompt = yield* registry.runPrompt(flow, input).pipe(
      Effect.mapError((cause) => refused("invalid_pack", portable(cause.message)))
    )
    return {
      pack: bundle.manifest.name,
      flow,
      digest: bundle.digest,
      source,
      input,
      example: options.data === undefined,
      prompt: portable(prompt),
      modelCalled: false as const,
      kept: source.kind === "kept"
    }
  }))

/**
 * The result of {@link keep}. `changed` is `false` when these exact bytes were
 * already kept.
 * @category models
 * @since 1.0.0
 */
export interface Kept {
  readonly name: string
  readonly version: string
  readonly digest: string
  readonly source: Source
  readonly directory: string
  readonly flows: ReadonlyArray<string>
  readonly changed: boolean
}

/**
 * Keeps a pack in this project after a person accepts its digest.
 *
 * The bytes are read once: what `preview` shows is what is measured, accepted
 * and written. Without a terminal, `digest` must name the reviewed bytes.
 * @category constructors
 * @since 1.0.0
 */
export const keep = (
  spec: string,
  options: Location & {
    /** The digest already reviewed; replaces the question. */
    readonly digest?: string | undefined
    readonly preview: (inspection: Inspection) => Effect.Effect<void>
  }
): Effect.Effect<Kept, CliError.Refused | CliError.UsageError, Registry.Registry> =>
  Effect.scoped(Effect.gen(function*() {
    const opened = isFileSpec(spec) ? yield* openFile(spec, options.cwd) : yield* openBuiltin(spec)
    if (opened === undefined) return yield* Effect.fail(unknownPack(spec))
    const { bundle, source } = opened
    const inspection = describe(opened, yield* scan(bundle))
    const { digest, name, version } = inspection
    const flows = inspection.flows.map((flow) => flow.name)
    const outcome = { name, version, digest, source, directory: `${Project.packsDirectory("")}/${name}`, flows }
    if (inspection.problems.length > 0) {
      return yield* Effect.fail(
        refused("pack_refused", `Pack ${name} cannot be kept. ${inspection.problems.join(". ")}`)
      )
    }
    if ((yield* PackStore.names(options.root)).includes(name)) {
      const existing = yield* PackStore.read(options.root, name)
      if (existing.digest === digest) return { ...outcome, changed: false }
      return yield* Effect.fail(
        refused(
          "pack_exists",
          `This project keeps a different pack named ${name}. Run smthrs pack remove ${name} first`
        )
      )
    }
    const taken = new Set((yield* (yield* Registry.Registry).list()).map((entry) => entry.name))
    const collisions = flows.filter((flow) => taken.has(flow) || flow.startsWith("system/"))
    if (collisions.length > 0) {
      return yield* Effect.fail(
        refused("pack_flow_collision", `This project already has a flow named ${collisions.join(", ")}`)
      )
    }
    yield* options.preview(inspection)
    if (options.digest === undefined) {
      const ui = yield* Ui.current
      const accepted = ui.interactive && (yield* ui.confirm({
        message: `Keep ${name} ${version} in this project?`,
        initialValue: false,
        nonInteractive: false
      }))
      if (!accepted) {
        return yield* Effect.fail(
          new CliError.UsageError({
            message: `Pack not kept. After reviewing it, pass --digest ${digest} to keep exactly these bytes`
          })
        )
      }
    } else if (options.digest !== digest) {
      return yield* Effect.fail(
        refused("pack_digest_mismatch", `Pack not kept. You accepted ${options.digest}, and this pack is ${digest}`)
      )
    }
    yield* PackStore.write(options.root, bundle, source.kind === "builtin" ? "builtin" : source.label)
    return { ...outcome, changed: true }
  }))

/**
 * Removes a kept pack. A pack someone edited is refused, never deleted.
 * @category constructors
 * @since 1.0.0
 */
export const remove = (
  root: string,
  name: string
): Effect.Effect<{ readonly name: string; readonly digest: string; readonly removed: true }, CliError.Refused> =>
  Effect.map(PackStore.remove(root, name), (kept) => ({ name, digest: kept.digest, removed: true as const }))

/**
 * The bundle {@link share} wrote. `omitted` names files beside a flow that a
 * pack cannot carry.
 * @category models
 * @since 1.0.0
 */
export interface Shared {
  readonly name: string
  readonly version: string
  readonly digest: string
  readonly file: string
  readonly flows: ReadonlyArray<string>
  readonly files: ReadonlyArray<string>
  readonly omitted: ReadonlyArray<string>
}

/** One project flow's Markdown and fixtures, reached without following a link. */
const collect = (root: string, flow: string) => {
  const directory = join(Project.flowsDirectory(root), ...flow.split("/"))
  const relativePath = relative(root, directory)
  let current = root
  for (const part of relativePath.split(sep)) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (stat === undefined) throw refused("flow_not_found", `No flow named ${flow} in ${Project.flowsDirectory(root)}`)
    if (!stat.isDirectory()) throw refused("unsafe_pack_path", `${current} must be a directory, not a link`)
  }
  const entries = readdirSync(directory).sort()
  const module = entries.find((entry) => entry === "flow.ts" || entry === "flow.vibe")
  if (module !== undefined || !entries.includes("flow.mdx")) {
    throw refused("flow_not_markdown", `Flow ${flow} is not a flow.mdx. A pack holds Markdown flows only`)
  }
  const files = [{ path: `flows/${flow}/flow.mdx`, contents: PackStore.readText(join(directory, "flow.mdx")) }]
  const omitted = entries.filter((entry) => !["flow.mdx", "fixtures", ".DS_Store"].includes(entry))
  if (entries.includes("fixtures")) {
    const fixtures = join(directory, "fixtures")
    if (!lstatSync(fixtures).isDirectory()) {
      throw refused("unsafe_pack_path", `${fixtures} must be a directory, not a link`)
    }
    for (const entry of readdirSync(fixtures).sort()) {
      const path = `flows/${flow}/fixtures/${entry}`
      if (PackBundle.fixtureOf(path) === flow) files.push({ path, contents: PackStore.readText(join(fixtures, entry)) })
      else if (entry !== ".DS_Store") omitted.push(`fixtures/${entry}`)
    }
  }
  return { files, omitted: omitted.map((entry) => `${flow}/${entry}`) }
}

/**
 * Writes project flows and their fixtures to one new local file. It refuses to
 * replace a file, and refuses text that looks like a credential or names this
 * machine's directories.
 * @category constructors
 * @since 1.0.0
 */
export const share = (
  flows: ReadonlyArray<string>,
  options: Location & { readonly output: string; readonly name?: string | undefined; readonly version: string }
): Effect.Effect<Shared, CliError.Refused | CliError.UsageError> =>
  Effect.scoped(Effect.gen(function*() {
    const io = (description: string) => (cause: unknown) =>
      cause instanceof CliError.Refused ? cause : new CliError.Refused({
        fault: "infra",
        code: "pack_io_failed",
        message: `${description}: ${(cause as NodeJS.ErrnoException).code ?? "unknown error"}`
      })
    const named = [...new Set(flows)]
    const malformed = named.find((flow) => PackBundle.flowOf(`flows/${flow}/flow.mdx`) === undefined)
    if (malformed !== undefined) {
      return yield* Effect.fail(new CliError.UsageError({ message: `${JSON.stringify(malformed)} is not a flow name` }))
    }
    const name = options.name ?? named[0]!.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")
    const collected = yield* Effect.try({
      try: () => named.map((flow) => collect(options.root, flow)),
      catch: io("Could not read the flow")
    })
    const files = collected.flatMap((entry) => entry.files)
    const machine = [homedir(), resolve(options.root), realpathSync(options.root)].filter((path) => path !== sep)
    // The journal's rules, as `flow save` uses. The wider diagnostic ones read
    // `tsc -p tsconfig.json` as a password, and a refusal here has no override.
    const personal = files.find(({ contents }) =>
      machine.some((path) => contents.includes(path)) || Redaction.redact(contents) !== contents
    )
    if (personal !== undefined) {
      return yield* Effect.fail(
        refused(
          "pack_private_content",
          `${personal.path} holds something that looks like a credential, or a path on this machine. Remove it, then share again`
        )
      )
    }
    const bundle = yield* PackBundle.make(PackBundle.manifest(name, options.version), files)
    const scanned = yield* scan(bundle)
    const { problems } = describe({ bundle, source: { kind: "file", label: name } }, scanned)
    // A project flow that declares nothing gets every capability here and none
    // in a pack, so sharing it would hand over a flow that behaves differently.
    const undeclared = scanned.descriptors.filter((entry) => !Object.hasOwn(entry.frontmatter, "capabilities"))
      .map((entry) => `Flow ${entry.name} does not declare its capabilities`)
    if (problems.length + undeclared.length > 0) {
      return yield* Effect.fail(
        refused("pack_refused", `Nothing was shared. ${[...undeclared, ...problems].join(". ")}`)
      )
    }
    // Opening a pack file bounds its encoded size, which JSON escaping can raise
    // well past the raw contents `PackBundle.make` measured.
    const text = PackBundle.encode(bundle)
    const bytes = Buffer.byteLength(text)
    if (bytes > PackBundle.maximumBytes) {
      return yield* Effect.fail(
        refused(
          "invalid_pack",
          `Nothing was shared. The pack file would be ${bytes} bytes, and the limit is ${PackBundle.maximumBytes}. ` +
            "JSON escapes every newline, quote and backslash, so the file is larger than its flows and fixtures. " +
            "Shorten a flow or fixture, or share fewer flows"
        )
      )
    }
    const file = resolve(options.cwd, options.output)
    yield* Effect.try({
      try: () => {
        if (!statSync(dirname(file)).isDirectory()) {
          throw refused("unsafe_pack_path", `${dirname(file)} is not a directory`)
        }
        writeFileSync(file, text, { encoding: "utf8", flag: "wx" })
      },
      catch: (cause) =>
        (cause as NodeJS.ErrnoException).code === "EEXIST"
          ? refused("pack_output_exists", `${file} already exists. Choose another --output`)
          : io("Could not write the pack file")(cause)
    })
    return {
      name,
      version: options.version,
      digest: bundle.digest,
      file,
      flows: named,
      files: bundle.files.map((entry) => entry.path),
      omitted: collected.flatMap((entry) => entry.omitted)
    }
  }))
