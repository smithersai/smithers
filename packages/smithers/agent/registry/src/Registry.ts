/**
 * Refreshable, progressively-disclosed flow registry.
 *
 * Lookup, first-found collision handling, on-demand bodies, and same-session
 * rediscovery. Governing contract: `packages/smithers/agent/registry/docs/api.md`, published
 * as https://smithers.sh/docs/reference/api/registry.
 *
 * @since 0.1.0
 */

import { Context, Effect, Layer, Option, Path, Ref, Semaphore } from "effect"
import * as FileSystem from "effect/FileSystem"
import * as Result from "effect/Result"
import {
  DiscoveryWarning,
  executionDigest,
  type FlowBody,
  FlowBodyModule,
  FlowDescriptor,
  projectFlowsDirectory,
  retiredProjectFlowsDirectory,
  type Source
} from "./Descriptor.ts"
import { Discovery, layer as discoveryLayer, type SkillSource } from "./Discovery.ts"
import type * as ExecutionSnapshot from "./ExecutionSnapshot.ts"
import { readVerifiedBody } from "./internal/Body.ts"
import * as MarkdownFlow from "./MarkdownFlow.ts"
import * as Pack from "./Pack.ts"
import type { DiscoveryError, RegistryError } from "./RegistryError.ts"
import { registryError } from "./RegistryError.ts"

/**
 * Configuration for constructing a registry from ordered discovery sources.
 *
 * Sources are scanned in caller order. The canonical order is system, project,
 * plugin, then foreign sources.
 *
 * @category models
 * @since 0.1.0
 */
export interface Config {
  readonly snapshots?: ExecutionSnapshot.Service | undefined
  readonly sources: ReadonlyArray<Source>
  /**
   * Installed packs, scanned after `sources` and folded in under the same
   * first-found rule, so a source entry shadows a pack entry of the same name.
   * Omit it for a registry with no packs.
   */
  readonly packs?: PackConfig | undefined
}

/**
 * The pack half of a {@link Config}.
 *
 * `runtimeVersion` is required rather than optional because it is the only
 * thing `requires.smithers` can be checked against: an optional field would
 * silently skip the check for every caller that forgot it, which is the one
 * failure mode a compatibility range exists to prevent.
 *
 * @category models
 * @since 0.1.0
 */
export interface PackConfig {
  /** The packs to scan. Precedence is `origin`, not caller order. */
  readonly installed: ReadonlyArray<Pack.Installed>
  /** The runtime version every pack's `requires.smithers` is checked against. */
  readonly runtimeVersion: string
  /**
   * The dependency root whose lockfiles every pack descriptor binds, as a
   * {@link Source}'s `lockfileRoot` does. Lockfile drift then gives a pack
   * flow a new execution identity that admission can approve, instead of
   * leaving its retained snapshot refusing every later run.
   * {@link layerProject} sets the project root.
   */
  readonly lockfileRoot?: string | undefined
}

/**
 * A refreshable snapshot of discovered flow descriptors.
 *
 * Reads observe one complete snapshot. `refresh` rescans all configured
 * sources and atomically replaces it only after every source succeeds.
 * Overlapping refreshes run one at a time, so the last one started publishes
 * last.
 * Descriptors and warnings returned by the service are frozen copies owned by
 * the registry. Mutating a descriptor or configuration value supplied by a
 * caller cannot change later registry answers.
 *
 * @category services
 * @since 0.1.0
 */
export interface Registry {
  readonly snapshots?: ExecutionSnapshot.Service | undefined
  /** Returns descriptors in deterministic first-found order. */
  readonly list: () => Effect.Effect<ReadonlyArray<FlowDescriptor>>
  /** Returns the descriptors visible to model invocation. */
  readonly visible: () => Effect.Effect<ReadonlyArray<FlowDescriptor>>
  /** Looks up a descriptor by name. */
  readonly get: (name: string) => Effect.Effect<FlowDescriptor, RegistryError>
  /** Looks up a descriptor by name without failing when it is absent. */
  readonly getOption: (name: string) => Effect.Effect<Option.Option<FlowDescriptor>>
  /** Loads one snapshot's body, optionally requiring the reviewed executable identity. */
  readonly loadBody: (
    name: string,
    expectedExecutionDigest?: string | undefined
  ) => Effect.Effect<FlowBody, RegistryError | DiscoveryError>
  /** Runs a markdown flow with its fixed decoded `{ args: string }` input. */
  readonly runPrompt: (
    name: string,
    input: MarkdownFlow.Input
  ) => Effect.Effect<MarkdownFlow.Output, RegistryError | DiscoveryError>
  /** Atomically replaces the snapshot after rescanning every configured source. */
  readonly refresh: () => Effect.Effect<void, RegistryError | DiscoveryError>
  /** Returns all discovery and collision warnings. */
  readonly warnings: () => Effect.Effect<ReadonlyArray<DiscoveryWarning>>
}

/**
 * Service tag for the refreshable flow registry.
 *
 * @category services
 * @since 0.1.0
 */
export const Registry: Context.Service<Registry, Registry> = Context.Service("flows/registry/Registry")

interface RetainedDescriptor {
  readonly descriptor: FlowDescriptor
  readonly system: boolean
}

interface Snapshot {
  readonly entries: ReadonlyArray<FlowDescriptor>
  readonly visible: ReadonlyArray<FlowDescriptor>
  readonly byName: ReadonlyMap<string, FlowDescriptor>
  readonly warnings: ReadonlyArray<DiscoveryWarning>
}

/**
 * The one `not_found`, named for the method the caller invoked.
 *
 * `method` is a field rather than a constant because a caller reading a
 * failure needs to know which of `get`, `loadBody`, and `runPrompt` refused
 * the name it passed, which is what `docs/troubleshooting.md` promises.
 */
const notFound = (name: string, method: "get" | "loadBody" | "runPrompt"): RegistryError =>
  registryError({
    code: "not_found",
    method,
    description: `flow "${name}" was not found`
  })

const ownedValue = <A>(value: A, seen: WeakMap<object, object> = new WeakMap()): A => {
  if (value === null || typeof value !== "object") return value
  const input = value as object
  const previous = seen.get(input)
  if (previous !== undefined) return previous as A

  const copy: object = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value))
  seen.set(input, copy)
  for (const key of Reflect.ownKeys(input)) {
    const property = Object.getOwnPropertyDescriptor(input, key)!
    Object.defineProperty(copy, key, {
      configurable: Boolean(property.configurable),
      enumerable: Boolean(property.enumerable),
      writable: true,
      value: ownedValue(Reflect.get(input, key), seen)
    })
  }
  return Object.freeze(copy) as A
}

/**
 * One deep, frozen copy of a descriptor the registry owns outright.
 *
 * Re-constructing through the class is what drops any own property a caller
 * hung on the value it passed; the single `ownedValue` pass over the result is
 * what makes the copy deep and frozen. Doing both in one pass matters: a copy
 * per field followed by a copy of the assembled descriptor cloned every
 * descriptor twice per `refresh`, and gave each field its own `seen` map, so a
 * value two fields shared came back as two objects. One pass and one map keeps
 * the cost at one traversal per descriptor and preserves that sharing.
 */
const ownedDescriptor = (entry: FlowDescriptor): FlowDescriptor => ownedValue(new FlowDescriptor({ ...entry }))

const ownedConfig = (config: Config): Config => ({
  snapshots: config.snapshots,
  ...ownedValue({
    sources: [...config.sources],
    ...(config.packs === undefined
      ? {}
      : {
        packs: {
          installed: [...config.packs.installed],
          runtimeVersion: config.packs.runtimeVersion,
          ...(config.packs.lockfileRoot === undefined ? {} : { lockfileRoot: config.packs.lockfileRoot })
        }
      })
  })
})

/**
 * Projects already-folded entries into the snapshot the service reads.
 *
 * First-found precedence is {@link firstFound}'s, so this is a projection and
 * not a second dedupe: every entry it receives has a distinct name.
 */
const snapshotFrom = (
  entries: ReadonlyArray<FlowDescriptor>,
  registryWarnings: ReadonlyArray<DiscoveryWarning>
): Snapshot => {
  const byName = new Map<string, FlowDescriptor>()
  const snapshotEntries = entries.map(ownedDescriptor)
  for (const entry of snapshotEntries) {
    byName.set(entry.name, entry)
  }
  const frozenEntries = Object.freeze(snapshotEntries)
  return {
    entries: frozenEntries,
    visible: Object.freeze(frozenEntries.filter((entry) => entry.modelInvocable)),
    byName,
    warnings: Object.freeze(registryWarnings.map((warning) => ownedValue(warning)))
  }
}

/**
 * The one first-found fold both registry constructors use.
 *
 * A collision keeps the first entry and reports one `duplicate_name` warning.
 * That holds when the first entry is a system flow too: the later entry is
 * dropped, so a pack or project that names a flow like a system flow loses
 * that one flow and cannot deny the whole catalog. Only a system source that
 * arrives second is a refusal, because a system flow must never be shadowed;
 * the caller owns that refusal. `fold` returns it rather than failing, so
 * {@link layerFromDescriptors} and the pack fold share this dedupe and its
 * wording without acquiring a failure channel they can never use: their batch
 * is never a system source, so it cannot collide that way.
 */
const firstFound = (): {
  readonly entries: ReadonlyArray<FlowDescriptor>
  readonly warnings: Array<DiscoveryWarning>
  readonly fold: (batch: ReadonlyArray<FlowDescriptor>, system: boolean) => RegistryError | undefined
} => {
  const retained = new Map<string, RetainedDescriptor>()
  const entries: Array<FlowDescriptor> = []
  const warnings: Array<DiscoveryWarning> = []
  return {
    entries,
    warnings,
    fold: (batch, system) => {
      for (const entry of batch) {
        const existing = retained.get(entry.name)
        if (existing === undefined) {
          retained.set(entry.name, { descriptor: entry, system })
          entries.push(entry)
          continue
        }

        if (system) {
          return registryError({
            code: "system_collision",
            method: "make",
            description: `flow "${entry.name}" collides with the system namespace`
          })
        }

        warnings.push(
          new DiscoveryWarning({
            code: "duplicate_name",
            path: entry.path,
            name: entry.name,
            message: existing.system
              ? `Flow name "${entry.name}" belongs to the system namespace; keeping the system flow from "${existing.descriptor.path}"`
              : `Duplicate flow name "${entry.name}"; keeping first entry from "${existing.descriptor.path}"`
          })
        )
      }
      return undefined
    }
  }
}

/**
 * Source scans in flight at once.
 *
 * Each scan is an independent directory walk, so a cold start otherwise pays
 * every source's latency end to end. Four overlaps the walks a configuration
 * realistically declares. Every scan is reduced to a `Result` and folded in
 * caller order afterwards, so first-found precedence, warning order, and which
 * failure is reported are exactly what the sequential fold reported.
 */
const sourceScanConcurrency = 4

/**
 * Scans every pack in a {@link PackConfig} and merges the results.
 *
 * Compatibility is checked for every pack before anything is scanned, and a
 * pack source that cannot be scanned fails as an `invalid_pack` naming the
 * pack rather than as a bare discovery error naming only a directory: a
 * missing `flows/` under a pack is the pack's defect, and an operator has to
 * be told which pack to reinstall.
 */
const scanPacks = (
  config: PackConfig,
  discovery: Discovery
): Effect.Effect<
  { readonly entries: ReadonlyArray<FlowDescriptor>; readonly warnings: ReadonlyArray<DiscoveryWarning> },
  RegistryError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    const installed = [...config.installed]
    const scans: Array<Pack.Scan> = []
    for (const pack of installed) {
      yield* Pack.checkCompatible(pack, path, config.runtimeVersion)
    }
    for (const pack of installed) {
      const entries: Array<FlowDescriptor> = []
      // A manifest warning `Pack.read` produced is the pack's own diagnostic,
      // so it is merged with the pack's scan warnings rather than left at the
      // boundary: `registry.warnings()` is where an operator reads both.
      const warnings: Array<DiscoveryWarning> = [...pack.warnings ?? []]
      const sources = yield* Pack.sources(pack, path)
      const sourceScans = yield* Effect.forEach(
        config.lockfileRoot === undefined
          ? sources
          : sources.map((source) => ({ ...source, lockfileRoot: config.lockfileRoot })),
        (source) => Effect.map(Effect.result(discovery.scan(source)), (scan) => ({ source, scan })),
        { concurrency: sourceScanConcurrency }
      )
      for (const { scan, source } of sourceScans) {
        if (Result.isFailure(scan)) {
          return yield* Effect.fail(
            registryError({
              code: "invalid_pack",
              method: "make",
              path: source.root,
              description:
                `pack "${pack.manifest.name}@${pack.manifest.version}" declares a source at "${source.root}" that could not be scanned`,
              cause: scan.failure
            })
          )
        }
        entries.push(...scan.success.entries)
        warnings.push(...scan.success.warnings)
      }
      scans.push({ pack, entries, warnings })
    }
    return Pack.merge(scans)
  })

const scanSources = (
  config: Config,
  discovery: Discovery
): Effect.Effect<Snapshot, RegistryError | DiscoveryError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const folded = firstFound()

    const sourceScans = yield* Effect.forEach(
      config.sources,
      (source) => Effect.map(Effect.result(discovery.scan(source)), (scan) => ({ source, scan })),
      { concurrency: sourceScanConcurrency }
    )
    for (const { scan, source } of sourceScans) {
      if (Result.isFailure(scan)) return yield* Effect.fail(scan.failure)
      folded.warnings.push(...scan.success.warnings)
      const collision = folded.fold(scan.success.entries, source.system === true)
      if (collision !== undefined) return yield* Effect.fail(collision)
    }

    // A pack's flows are scanned AFTER the caller's own sources and folded in
    // through the same first-found rule, so a project flow shadows a pack flow
    // of the same name and reports it as a duplicate. Precedence AMONG packs is
    // the pack's origin, which is `Pack.merge`'s rule and reports `shadowed`
    // naming both packs; a pack is never a system source, so `fold` cannot
    // report a collision here: a pack flow named like a system flow is dropped
    // with a warning.
    if (config.packs !== undefined) {
      const packed = yield* scanPacks(config.packs, discovery)
      folded.warnings.push(...packed.warnings)
      folded.fold(packed.entries, false)
    }

    return snapshotFrom(folded.entries, folded.warnings)
  })

const fromRef = (
  state: Ref.Ref<Snapshot>,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  refresh: Effect.Effect<void, RegistryError | DiscoveryError>,
  snapshots?: ExecutionSnapshot.Service
): Registry => {
  const getOption = Effect.fn("Registry.getOption")(
    function*(name: string): Effect.fn.Return<Option.Option<FlowDescriptor>> {
      return yield* Effect.map(Ref.get(state), (snapshot) => Option.fromUndefinedOr(snapshot.byName.get(name)))
    }
  )

  /** One snapshot lookup, reported as the public method that asked for it. */
  const lookup = (
    name: string,
    method: "get" | "loadBody" | "runPrompt"
  ): Effect.Effect<FlowDescriptor, RegistryError> =>
    Effect.flatMap(Ref.get(state), (snapshot) => {
      const entry = snapshot.byName.get(name)
      return entry === undefined ? Effect.fail(notFound(name, method)) : Effect.succeed(entry)
    })

  const get = Effect.fn("Registry.get")(function*(name: string): Effect.fn.Return<FlowDescriptor, RegistryError> {
    return yield* lookup(name, "get")
  })

  const loadBody = Effect.fn("Registry.loadBody")(
    function*(
      name: string,
      expectedExecutionDigest?: string
    ): Effect.fn.Return<FlowBody, RegistryError | DiscoveryError> {
      const restored = (verification?: RegistryError) =>
        snapshots === undefined || expectedExecutionDigest === undefined
          ? Effect.fail(
            registryError({
              code: "execution_changed",
              method: "loadBody",
              description: `flow "${name}" changed after planning; create and approve a new plan before running it`
            })
          )
          : snapshots.restore(expectedExecutionDigest).pipe(
            Effect.flatMap((source) =>
              source.descriptor.name !== name
                ? Effect.fail(
                  registryError({
                    code: "execution_changed",
                    method: "loadBody",
                    description: "Approved snapshot belongs to another flow"
                  })
                )
                : Effect.succeed(source)
            ),
            Effect.mapError((cause) =>
              registryError({
                code: "execution_changed",
                method: "loadBody",
                description: `${
                  verification?.message ?? "Approved source snapshot could not be restored"
                }; snapshot ${cause.code}: ${cause.message}`,
                cause
              })
            )
          )
      const live = yield* getOption(name)
      const pinned = expectedExecutionDigest !== undefined &&
          (Option.isNone(live) || executionDigest(live.value) !== expectedExecutionDigest)
        ? yield* restored() :
        undefined
      const descriptor = pinned?.descriptor ?? (yield* lookup(name, "loadBody"))
      if (expectedExecutionDigest !== undefined && executionDigest(descriptor) !== expectedExecutionDigest) {
        return yield* registryError({
          code: "execution_changed",
          method: "loadBody",
          path: descriptor.body.path,
          description: `flow "${name}" changed after planning; create and approve a new plan before running it`
        })
      }
      const bodyPath = descriptor.body.path
      const bytes = pinned === undefined ?
        yield* readVerifiedBody(fs, path, descriptor).pipe(
          Effect.mapError((failure) =>
            registryError({
              code: "body_unavailable",
              method: "loadBody",
              path: bodyPath,
              description: failure._tag === "changed"
                ? `body for flow "${name}" changed at "${bodyPath}" after discovery; refresh the registry before loading it`
                : failure._tag === "unmeasured"
                ? `body for flow "${name}" is unmeasured at "${bodyPath}"; refresh the registry before loading it`
                : `body for flow "${name}" is unavailable at "${bodyPath}"`,
              cause: failure._tag === "unreadable" ? failure.cause : undefined
            })
          ),
          Effect.catch((error) =>
            snapshots === undefined || expectedExecutionDigest === undefined
              ? Effect.fail(error)
              : Effect.map(restored(error), (source) => source.bytes)
          )
        ) :
        pinned.bytes
      if (descriptor.body._tag === "Module") {
        return new FlowBodyModule({ path: descriptor.body.path })
      }

      const text = new TextDecoder().decode(bytes)
      return MarkdownFlow.loadBody(text, descriptor.body.baseDirectory)
    }
  )

  const runPrompt = Effect.fn("Registry.runPrompt")(function*(
    name: string,
    input: MarkdownFlow.Input
  ): Effect.fn.Return<MarkdownFlow.Output, RegistryError | DiscoveryError> {
    // Looked up here so an unknown flow names the method the caller invoked
    // rather than the `loadBody` this delegates the body read to.
    yield* lookup(name, "runPrompt")
    const body = yield* loadBody(name)
    if (body._tag !== "Prompt") {
      return yield* registryError({
        code: "not_prompt_flow",
        method: "runPrompt",
        description: `flow "${name}" is module-backed and cannot be rendered as a markdown prompt`
      })
    }
    if (body.inputs === undefined) return MarkdownFlow.renderPrompt(body, input)
    const filled = MarkdownFlow.fillInputs(body, input)
    if (Result.isFailure(filled)) {
      return yield* registryError({ code: "invalid_input", method: "runPrompt", description: filled.failure })
    }
    return MarkdownFlow.renderPrompt(filled.success, { args: "" })
  })

  return Registry.of({
    snapshots,
    list: Effect.fn("Registry.list")(() => Effect.map(Ref.get(state), (snapshot) => snapshot.entries)),
    visible: Effect.fn("Registry.visible")(() => Effect.map(Ref.get(state), (snapshot) => snapshot.visible)),
    get,
    getOption,
    loadBody,
    runPrompt,
    refresh: Effect.fn("Registry.refresh")(() => refresh),
    warnings: Effect.fn("Registry.warnings")(() => Effect.map(Ref.get(state), (snapshot) => snapshot.warnings))
  })
}

/**
 * Scans ordered sources and constructs a refreshable first-found-wins
 * registry. Failed refreshes leave the previous complete snapshot in place.
 *
 * @category constructors
 * @since 0.1.0
 */
export const make = (
  config: Config
): Effect.Effect<
  Registry,
  RegistryError | DiscoveryError,
  Discovery | FileSystem.FileSystem | Path.Path
> => {
  const configSnapshot = ownedConfig(config)
  return Effect.gen(function*() {
    const discovery = yield* Discovery
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const scan = scanSources(configSnapshot, discovery).pipe(
      Effect.provideService(Path.Path, path),
      Effect.provideService(FileSystem.FileSystem, fs)
    )
    const initial = yield* scan
    const state = yield* Ref.make(initial)
    // Refreshes run one at a time. Two overlapping scans could otherwise
    // finish out of order and publish the older one last.
    const refreshLock = yield* Semaphore.make(1)
    const refresh = refreshLock.withPermits(1)(Effect.flatMap(scan, (snapshot) => Ref.set(state, snapshot)))
    return fromRef(state, fs, path, refresh, config.snapshots)
  })
}

/**
 * Provides a registry constructed from ordered discovery sources.
 *
 * @category layers
 * @since 0.1.0
 */
export const layer = (
  config: Config
): Layer.Layer<
  Registry,
  RegistryError | DiscoveryError,
  Discovery | FileSystem.FileSystem | Path.Path
> => Layer.effect(Registry)(make(config))

/**
 * How a project's flow registry is assembled.
 *
 * @category models
 * @since 1.0.0-rc.0
 */
export interface ProjectOptions {
  readonly snapshots?: ExecutionSnapshot.Service | undefined
  /** The project root. `<root>/.smithers/flows` is scanned for `flow.ts`, `flow.vibe`, `flow.mdx` and `SKILL.md`. */
  readonly root: string
  /** Additional workspace-relative skill libraries, scanned after project flows in declared order. */
  readonly skills?: ReadonlyArray<string | { readonly root: string }> | undefined
  /** Installed packs, scanned after project flows and checked against `runtimeVersion`. */
  readonly packs?: PackConfig | undefined
}

/**
 * The registry source for a project's own flows: `<root>/.smithers/flows`,
 * path-named and optional, with the retired `<root>/flows` probed for the one
 * `retired_root` warning. Discovery is confined to the real path of `root`: a
 * flow directory, entry file or imported module that a symbolic link carries
 * outside the project is refused with `outside_root`, so an untrusted clone
 * cannot publish a host directory's description. Every host that discovers a
 * project's flows builds its source here.
 *
 * @category constructors
 * @since 1.0.0
 */
export const projectSource = (
  path: { readonly join: (...segments: ReadonlyArray<string>) => string },
  root: string
): Source => ({
  source: "project",
  root: path.join(root, projectFlowsDirectory),
  naming: "path",
  optionalRoot: true,
  confinementRoot: root,
  lockfileRoot: root,
  undeclaredCapabilities: "all",
  retiredRoot: path.join(root, retiredProjectFlowsDirectory)
})

/**
 * Orders project flows before declared skill libraries. Library roots stay
 * within the project, including through symbolic links during discovery.
 * @category constructors
 * @since 1.0.0
 */
export const projectSources = (
  path: Path.Path,
  options: ProjectOptions
): ReadonlyArray<Source> => [
  projectSource(path, options.root),
  ...(options.skills ?? []).map((library): SkillSource => {
    const root = typeof library === "string" ? library : library.root
    if (
      typeof root !== "string" || root.trim() === "" || /^([/\\]|[A-Za-z]:)/.test(root) ||
      [...root].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
      root.split(/[/\\]/).includes("..")
    ) {
      throw new TypeError("Project skill roots must be workspace-relative directories")
    }
    return {
      source: "project-skills",
      root: path.join(options.root, ...root.trim().split(/[/\\]/)),
      naming: "frontmatter",
      skills: true,
      undeclaredCapabilities: "none",
      confinementRoot: options.root,
      lockfileRoot: options.root
    }
  })
]

/**
 * Provides a project's refreshable registry using portable discovery.
 *
 * Scans `<root>/.smithers/flows` first, then declared skill libraries, then
 * installed packs with their provenance and compatibility checks. Project
 * flows shadow skills and packs of the same name; earlier libraries shadow
 * later ones. Every refresh rescans all sources and packs. Flows left in a root `flows/` never load; the scan reports one
 * `retired_root` warning instead.
 *
 * The project source remains configured when `.smithers/flows/` is absent.
 * Each scan treats that absence as empty, so creating the first flow or
 * removing and recreating the directory is reflected on refresh. Access errors
 * still fail, and a missing declared pack directory remains an `invalid_pack`
 * failure.
 *
 * @category layers
 * @since 1.0.0-rc.0
 */
export const layerProject = (
  options: ProjectOptions
): Layer.Layer<Registry, RegistryError | DiscoveryError, FileSystem.FileSystem | Path.Path> =>
  Layer.unwrap(
    Effect.gen(function*() {
      const path = yield* Path.Path
      return layer({
        snapshots: options.snapshots,
        sources: projectSources(path, options),
        ...(options.packs === undefined
          ? {}
          : { packs: { ...options.packs, lockfileRoot: options.packs.lockfileRoot ?? options.root } })
      }).pipe(Layer.provide(discoveryLayer))
    })
  )

/**
 * Provides an in-memory descriptor snapshot while retaining lazy body loading.
 * Its refresh operation is a no-op because it has no discovery sources.
 *
 * @category layers
 * @since 0.1.0
 */
export const layerFromDescriptors = (
  entries: ReadonlyArray<FlowDescriptor>,
  warnings: ReadonlyArray<DiscoveryWarning> = [],
  snapshots?: ExecutionSnapshot.Service
): Layer.Layer<Registry, never, FileSystem.FileSystem | Path.Path> => {
  const folded = firstFound()
  // Descriptors handed to an in-memory registry are never a system source, so
  // `fold` cannot report a collision here.
  folded.fold(entries, false)
  const snapshot = snapshotFrom(folded.entries, [...warnings, ...folded.warnings])
  return Layer.effect(
    Registry,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const state = yield* Ref.make(snapshot)
      return fromRef(state, fs, path, Effect.void, snapshots)
    })
  )
}

/**
 * Scans a set of installed packs and constructs a registry over their merged
 * descriptors.
 *
 * This is the multi-source half of the registry. `layer` merges ordered
 * sources first-found, which is the right rule when the caller controls the
 * order; a pack set does not work that way. Precedence here is the pack's
 * `origin` — every `local` pack outranks every `installed` one — so a project
 * pack shadows a vendored flow of the same name whatever order the host
 * happened to list them in, and the shadowed definition is reported as a
 * `shadowed` warning naming both packs.
 *
 * Every pack's `requires.smithers` is checked before anything is scanned, so a
 * pack written against a newer runtime fails `incompatible_pack` at load
 * rather than at the first call into one of its flows.
 *
 * This is {@link layer} with no sources of its own, so `refresh` rescans every
 * pack the same way it rescans a source.
 *
 * @category layers
 * @since 0.1.0
 */
export const layerFromPacks = (
  packs: ReadonlyArray<Pack.Installed>,
  options: { readonly runtimeVersion: string }
): Layer.Layer<
  Registry,
  RegistryError | DiscoveryError,
  Discovery | FileSystem.FileSystem | Path.Path
> => layer({ sources: [], packs: { installed: packs, runtimeVersion: options.runtimeVersion } })

/**
 * Creates an empty registry stub with optional method overrides.
 *
 * @category constructors
 * @since 0.1.0
 * @throws {never} It only builds the stub.
 */
export const makeNoop = (overrides: Partial<Registry> = {}): Registry => {
  const get = (name: string): Effect.Effect<FlowDescriptor, RegistryError> => Effect.fail(notFound(name, "get"))
  return Registry.of({
    list: Effect.fn("Registry.list")(() => Effect.succeed([])),
    visible: Effect.fn("Registry.visible")(() => Effect.succeed([])),
    get,
    getOption: Effect.fn("Registry.getOption")(() => Effect.succeed(Option.none())),
    loadBody: Effect.fn("Registry.loadBody")((name) => Effect.fail(notFound(name, "loadBody"))),
    runPrompt: Effect.fn("Registry.runPrompt")((name) => Effect.fail(notFound(name, "runPrompt"))),
    refresh: Effect.fn("Registry.refresh")(() => Effect.void),
    warnings: Effect.fn("Registry.warnings")(() => Effect.succeed([])),
    ...overrides
  })
}

/**
 * Provides an empty registry stub with optional method overrides.
 *
 * @category layers
 * @since 0.1.0
 */
export const layerNoop = (overrides: Partial<Registry> = {}): Layer.Layer<Registry> =>
  Layer.succeed(Registry)(makeNoop(overrides))
