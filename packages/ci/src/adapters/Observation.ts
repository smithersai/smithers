/**
 * The local host's observation port: it inspects and analyzes a commit from
 * the host's private Git objects alone, and never runs repository code.
 *
 * An inspection reads the tree's paths and blob ids (`git ls-tree`), and the
 * text of only the files the plugins and the inventory read: manifests,
 * build scripts, Go sources, `package.json`, GitHub workflow files, local
 * action manifests and setup version files (`.nvmrc` and the like), each
 * up to 256 KiB. Its inventory is the tree's checks as they are today
 * (`Workflows.checksOf`): every step of every GitHub workflow job and every
 * `package.json` `test` script. Each check is one obligation, proven
 * inapplicable, conditional or blocked where a local run cannot stand for it;
 * blocked work is kept and runs nothing: a check blocked here, by its own
 * blocker, its runner's system or a job its job `needs:`, is never lowered
 * into a unit's command. The units that run a runnable check
 * are the language units planned over the tree (`Languages.planUnits`), or
 * one coarse unit when no plugin covers it; a unit no check runs is left
 * out, so every unit has a command to lower. An analysis answers the commit's
 * changed paths, with its signals marked missing, so the model abstains or
 * prioritizes rather than guessing.
 *
 * Given the host's tool versions, a setup action's version request they
 * satisfy is lifted, and the inspection's environment binds the versions it
 * stands on. Inspecting the commit being derived also witnesses each job its
 * first parent declared and its own tree no longer does (`removalsOf`).
 *
 * `proposeTools` composes the allowlisted plugins through `PluginFlow`, with a
 * proposer that offers each plugin whose manifest the redacted brief lists.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Commit, Inspection, Unit } from "../chain/index.ts"
import { answer, canonicalDigest, compareText, HOST_FEATURE_COUNT, sortedUnique } from "../chain/index.ts"
import { type Brief, type Inventory, proposeTools, REGISTRY, Toolbelt } from "../execution/PluginFlow.ts"
import { Observation, ObservationError, type ObservationShape } from "../ports/index.ts"
import { commitInfo, git, readBlobs } from "./Git.ts"
import { makeToolbelt, planUnits, type Tree } from "./Languages.ts"
import { isActionManifest } from "./LocalActions.ts"
import { rootManifestChecks } from "./RootManifests.ts"
import { toolOf } from "./Toolchains.ts"
import { type Check, checksOf, type HostTools, isRunnable, isWorkflow, machineBlocker } from "./Workflows.ts"

export { type Check, checksOf, type HostTools } from "./Workflows.ts"

/**
 * The most bytes of one file an inspection reads.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_READ_BYTES = 256 * 1024

const MANIFESTS = new Set(REGISTRY.flatMap((plugin) => plugin.manifests))

/** The files a setup action's version file input names. */
const VERSION_FILES = new Set([
  ".nvmrc",
  ".node-version",
  ".python-version",
  ".tool-versions",
  ".go-version",
  ".ruby-version",
  ".java-version",
  ".bun-version",
  "rust-toolchain",
  "rust-toolchain.toml"
])

const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".")

/**
 * Whether an inspection reads a file's text: what a plugin or the inventory reads, with the local action manifests and
 * the version files the workflows' setup actions read.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const readsText = (path: string): boolean => {
  const base = baseOf(path)
  return MANIFESTS.has(base) || base === "package.json" || base === "build.rs" || path.endsWith(".go") ||
    isWorkflow(path) || isActionManifest(path) || VERSION_FILES.has(base)
}

/**
 * A tree's inventory as the tool belt reads it.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const inventoryOf = (tree: Tree, hostTools?: HostTools): Inventory => ({
  files: [...tree.keys()].sort(compareText),
  commands: checksOf(tree, hostTools).filter(isRunnable).map((check) => ({
    id: check.id,
    cwd: check.cwd,
    run: check.run
  })),
  notes: []
})

/**
 * A planned unit's id as a build label can carry it: `rust-cargo:core` becomes `rust-cargo_core`.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const unitId = (planned: string): string => planned.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 96)

const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`

const jobKey = (source: string, job: string): string => `${source}\u0000${job}`

/**
 * Each check's blocker on `platform`, in the checks' order: its own blocker, else its runner's system,
 * then one `needs_blocked:<job>` per job its job `needs:` that is blocked or may not run, directly or
 * through another. A check proven inapplicable blocks nothing, and a job it stands for blocks none that
 * needs it: such a dependent is already proven inapplicable itself unless its `if:` calls a status
 * function, and then its own condition decides. A job in or behind a `needs:` cycle is `needs_cycle`:
 * GitHub runs neither.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const blockersOn = (checks: ReadonlyArray<Check>, platform: string): ReadonlyArray<string | null> => {
  const own = (check: Check): string | null =>
    check.condition === "no" ? null : check.blocker ?? machineBlocker(check.machine, platform)
  const jobs = new Map<string, Array<Check>>()
  for (const check of checks) {
    const key = jobKey(check.source, check.job)
    jobs.set(key, [...(jobs.get(key) ?? []), check])
  }
  const resolved = new Map<string, ReadonlyArray<string>>()
  const visiting = new Set<string>()
  const upstream = (key: string): ReadonlyArray<string> => {
    const known = resolved.get(key)
    if (known !== undefined) return known
    if (visiting.has(key)) return ["needs_cycle"]
    visiting.add(key)
    const [first] = jobs.get(key)!
    const found = first!.needs.flatMap((needed) => {
      const them = jobs.get(jobKey(first!.source, needed))
      // A job no workflow declares is already the check's own `needs_missing` blocker.
      if (them === undefined) return []
      const theirs = upstream(jobKey(first!.source, needed))
      if (theirs.includes("needs_cycle")) return ["needs_cycle"]
      if (them.every((check) => check.condition === "no")) return []
      const unsatisfied = theirs.length > 0 || them.some((check) => own(check) !== null) ||
        them.every((check) => check.condition !== "yes")
      return unsatisfied ? [`needs_blocked:${needed}`] : []
    })
    visiting.delete(key)
    const result = sortedUnique(found)
    resolved.set(key, result)
    return result
  }
  return checks.map((check) => {
    if (check.condition === "no") return null
    const reasons = [own(check), ...upstream(jobKey(check.source, check.job))].filter((reason) => reason !== null)
    return reasons.length === 0 ? null : reasons.join(",")
  })
}

/** The jobs that `needs:` each check's job, as `<workflow>#<job>` ids: the obligations that require it. */
const requiredByOf = (checks: ReadonlyArray<Check>): (check: Check) => ReadonlyArray<string> => {
  const dependents = new Map<string, Array<string>>()
  for (const check of checks) {
    for (const needed of check.needs) {
      const key = jobKey(check.source, needed)
      dependents.set(key, [...(dependents.get(key) ?? []), `${check.source}#${check.job}`])
    }
  }
  return (check) => sortedUnique(dependents.get(jobKey(check.source, check.job)) ?? [])
}

const under = (root: string, path: string): boolean => root === "." || path === root || path.startsWith(`${root}/`)

/**
 * The host tools the runnable checks' setup actions stand on, as `<tool>=<version>`, sorted: the environment a proof
 * of them binds. None without host tools.
 */
const toolchainEnv = (checks: ReadonlyArray<Check>, hostTools: HostTools | undefined): ReadonlyArray<string> => {
  const used = new Set(checks.flatMap((check) => check.toolchains.map((toolchain) => toolOf(toolchain.split(":")[0]!))))
  return sortedUnique(
    Object.entries(hostTools ?? {}).filter(([tool]) => used.has(tool)).map(([tool, version]) => `${tool}=${version}`)
  )
}

/**
 * The inspection of a tree: its units, one required obligation per check and the digests of what it read. With the
 * host's tool versions, a setup action's version request the host satisfies is lifted, and the environment binds the
 * versions the runnable checks stand on.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const inspectionOf = (tree: Tree, platform: string, hostTools?: HostTools): Inspection => {
  const checks = checksOf(tree, hostTools)
  const blockers = blockersOn(checks, platform)
  // Only work that runs on this platform is lowered: a blocked check's command never reaches a unit.
  const runnable = checks.filter((check, index) => blockers[index] === null && check.condition !== "no")
  const planned = planUnits(tree, runnable.map((check) => ({ id: check.id, cwd: check.cwd, run: check.run })))
  const runs = (check: Check): ReadonlyArray<string> => {
    const covering = planned.filter((unit) => unit.plugin !== "coarse" && under(unit.root, check.cwd))
    return (covering.length > 0 ? covering : planned.filter((unit) => unit.id === `coarse:${check.id}`))
      .map((unit) => unitId(unit.id))
  }
  // Each unit runs, from the checkout's root, every runnable check it covers, in the checks' order.
  const commands = new Map<string, Array<string>>()
  for (const check of runnable) {
    for (const unit of runs(check)) {
      commands.set(unit, [...(commands.get(unit) ?? []), `(cd ${shellQuote(check.cwd)} && ${check.run})`])
    }
  }
  // A unit no check runs has nothing to lower: it is left out, and its edges pass through to what it reaches.
  const byId = new Map(planned.map((unit) => [unitId(unit.id), unit]))
  const reach = (id: string, seen: Set<string>): ReadonlyArray<string> =>
    byId.get(id)!.deps.map(unitId).flatMap((dep) => {
      if (seen.has(dep)) return []
      seen.add(dep)
      return commands.has(dep) ? [dep] : reach(dep, seen)
    })
  const units: Array<Unit> = planned.filter((unit) => commands.has(unitId(unit.id))).map((unit) => ({
    id: unitId(unit.id),
    rule: unit.plugin,
    attrs: canonicalDigest(["attrs", unit.plugin, unit.root]),
    deps: sortedUnique(reach(unitId(unit.id), new Set([unitId(unit.id)]))),
    inputs: unit.inputs,
    outputs: canonicalDigest(["outputs", unit.id, unit.produces]),
    boundary: "hard",
    capabilities: canonicalDigest(["capabilities", unit.plugin])
  }))
  const declarations = units.map((unit): [string, string] => [unit.id, commands.get(unit.id)!.join(" && ")])
  const requiredBy = requiredByOf(checks)
  const workflows = checks.map((check, index) => {
    const blocker = blockers[index] ?? null
    return {
      origin: {
        source: check.source,
        job: check.job,
        event: check.event,
        matrixTyped: check.matrix,
        step: check.step,
        machine: check.machine,
        requiredBy: requiredBy(check)
      },
      condition: check.condition,
      conditionProof: check.conditionProof,
      // Blocked or inapplicable work runs nothing.
      units: blocker === null && check.condition !== "no" ? sortedUnique(runs(check)) : [],
      equivalence: null,
      blocker
    }
  })
  const bound = toolchainEnv(runnable, hostTools)
  return {
    inventory: canonicalDigest(["inventory", inventoryOf(tree, hostTools)]),
    labels: canonicalDigest(["labels", units.map((unit) => unit.id)]),
    platform: canonicalDigest(["platform", platform]),
    env: canonicalDigest(bound.length === 0 ? ["env", "isolated"] : ["env", "isolated", bound]),
    declarations,
    units,
    workflows,
    removals: []
  }
}

/**
 * The jobs of a commit's first parent that the commit removes, each with a witness: every job whose checks the parent's
 * tree declares and the commit's does not. A job's name is read from the files that declare it alone (its workflow or
 * `package.json`, and the local reusable workflows it expands), so a job disappears here only when the commit changed
 * or deleted one of them. A job of the trusted parent that this commit's own first parent did not declare is never
 * witnessed, and stays an unexplained disappearance.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const removalsOf = (
  parent: Tree,
  tree: Tree,
  commits: { readonly parent: string; readonly oid: string }
): Inspection["removals"] => {
  const kept = new Set(checksOf(tree).map((check) => jobKey(check.source, check.job)))
  const removed = new Map<string, { readonly source: string; readonly job: string }>()
  for (const { job, source } of checksOf(parent)) {
    const key = jobKey(source, job)
    if (!kept.has(key)) removed.set(key, { source, job })
  }
  return [...removed.entries()].sort(([a], [b]) => compareText(a, b)).map(([, { job, source }]) => ({
    source,
    job,
    witness: canonicalDigest(["removal", commits.parent, commits.oid, source, job])
  }))
}

/**
 * The most characters of blob text one observation session keeps across the trees it reads.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_CACHED_CHARS = 32 * 1024 * 1024

/**
 * Blob text by oid, kept across the trees one observation session reads: an oid names its content, so an entry is
 * never stale. The least recently read entries leave first once the texts exceed `limit` characters.
 *
 * @category inspection
 * @since 1.0.0
 */
export interface BlobCache {
  readonly get: (oid: string) => string | undefined
  readonly set: (oid: string, text: string) => void
}

/**
 * An empty blob cache holding at most `limit` characters.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const makeBlobCache = (limit = MAX_CACHED_CHARS): BlobCache => {
  const texts = new Map<string, string>()
  let held = 0
  return {
    get: (oid) => {
      const text = texts.get(oid)
      if (text !== undefined) {
        texts.delete(oid)
        texts.set(oid, text)
      }
      return text
    },
    set: (oid, text) => {
      held += text.length - (texts.get(oid)?.length ?? 0)
      texts.delete(oid)
      texts.set(oid, text)
      for (const [oldest, kept] of texts) {
        if (held <= limit) break
        texts.delete(oldest)
        held -= kept.length
      }
    }
  }
}

/**
 * The files of a tree in the host's private repository: each path with its text where an inspection reads it,
 * else its blob id (which is its content's identity). Every text `cache` lacks is read in one `git cat-file --batch`,
 * then kept in it; text is trimmed, as Git's answers always were, so a tree reads the same however it was fetched.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const readTree = (gitDir: string, tree: string, cache: BlobCache = makeBlobCache()) =>
  Effect.gen(function*() {
    const listing = yield* git(["ls-tree", "-r", "-z", "--full-tree", "-l", tree], { gitDir })
    const entries: Array<{ readonly path: string; readonly oid: string; readonly readable: boolean }> = []
    for (const entry of listing.split("\0").filter((line) => line.length > 0)) {
      const tab = entry.indexOf("\t")
      const [mode, type, oid, size] = entry.slice(0, tab).split(/\s+/)
      const path = entry.slice(tab + 1)
      if (type !== "blob" || mode === "120000") continue
      entries.push({ path, oid: oid!, readable: readsText(path) && Number(size) <= MAX_READ_BYTES })
    }
    const texts = new Map<string, string>()
    for (const { oid, readable } of entries) {
      const known = readable ? cache.get(oid) : undefined
      if (known !== undefined) texts.set(oid, known)
    }
    const wanted = entries.filter((entry) => entry.readable && !texts.has(entry.oid)).map((entry) => entry.oid)
    for (const [oid, text] of yield* readBlobs(gitDir, wanted)) {
      texts.set(oid, text.trim())
      cache.set(oid, text.trim())
    }
    const files = new Map<string, string>()
    for (const { oid, path, readable } of entries) files.set(path, readable ? texts.get(oid)! : `blob:${oid}`)
    return files as Tree
  })

/**
 * What the local observation port needs.
 *
 * @category models
 * @since 1.0.0
 */
export interface LocalObservationOptions {
  readonly gitDir: string
  readonly issuer: string
  /** The host's platform, such as `darwin-arm64`. */
  readonly platform: string
  /** The host's tool versions, by tool; a setup action's version request is lifted only where they satisfy it. */
  readonly hostTools?: HostTools | undefined
  /** Session-scoped discovery for hosts without a fixed tool list. Explicit hostTools take precedence. */
  readonly discoverHostTools?: Effect.Effect<HostTools> | undefined
}

/**
 * The proposer of the local tool belt: each allowlisted plugin whose manifest the brief lists, scoped to its directory.
 *
 * @category toolbelt
 * @since 1.0.0
 * @throws {never}
 */
export const proposeFromBrief = (brief: Brief): string =>
  JSON.stringify({
    inventory: brief.inventory,
    previousToolset: brief.previousToolset,
    candidates: sortedUnique(brief.manifests.map((m) => `${m.plugin}\u0000${dirOf(m.path)}`)).slice(0, 16).map(
      (key) => {
        const [pluginId, scope] = key.split("\u0000")
        const plugin = REGISTRY.find((entry) => entry.id === pluginId)!
        return {
          pluginId,
          version: plugin.version,
          scope,
          optionsDigest: canonicalDigest(["options", pluginId, scope]),
          expectedFactKinds: [...plugin.factKinds]
        }
      }
    ),
    reasonCodes: ["manifests"]
  })

/**
 * The local observation port over a private repository. Every demand is answered from the commit it names, read
 * from the private repository's objects: a commit of the checkout, a rebased survivor or a counterfactual tree alike.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const makeLocalObservation = (options: LocalObservationOptions): ObservationShape => {
  // The two trees read last: a commit's and its first parent's, which an inspection compares.
  let recent: ReadonlyArray<{ readonly tree: string; readonly files: Tree }> = []
  // Blob text across every tree this session reads: a commit's unchanged manifests are read from Git once.
  const blobs = makeBlobCache()
  const toolbelt = makeToolbelt((brief) => Effect.succeed(proposeFromBrief(brief)))
  const read = (tree: string) => {
    const cached = recent.find((entry) => entry.tree === tree)
    return cached !== undefined ?
      Effect.succeed(cached.files) :
      Effect.tap(readTree(options.gitDir, tree, blobs), (files) =>
        Effect.sync(() => {
          recent = [{ tree, files }, ...recent].slice(0, 2)
        }))
  }
  const filesOf = (key: string, tree: string) =>
    Effect.mapError(read(tree), () => new ObservationError({ reason: "missing_object", key }))
  // A parent that cannot be read witnesses no removal, so every disappearance stays unexplained.
  const removed = (commit: Commit, files: Tree) =>
    Effect.gen(function*() {
      const parent = commit.parents[0]
      if (parent === undefined) return []
      const info = yield* commitInfo(options.gitDir, parent)
      return removalsOf(yield* read(info.tree), files, { parent, oid: commit.oid })
    }).pipe(
      Effect.catch((error) => Effect.as(Effect.logWarning("parent tree unreadable; no removal witnessed", error), []))
    )
  // Only workflow setup actions and implied root checks consult the host. Decide for each
  // requested tree, including later commits and counterfactuals, never from the checkout.
  const needsTools = (files: Tree) => {
    if ([...files.keys()].some(isWorkflow)) return true
    if (rootManifestChecks(files, [], undefined).length === 0) return false
    // A root test supersedes implied checks. Use the inventory's parser so a
    // placeholder script still falls through, without parsing every workspace.
    const root = files.get("package.json")
    return root === undefined || checksOf(new Map([["package.json", root]])).length === 0
  }
  const toolsFor = (files: Tree) =>
    options.hostTools !== undefined || options.discoverHostTools === undefined || !needsTools(files)
      ? Effect.succeed(options.hostTools)
      : options.discoverHostTools
  const inspect: ObservationShape["inspect"] = (key, demand, commit) =>
    Effect.gen(function*() {
      const files = yield* filesOf(key, demand.tree)
      const inspection = inspectionOf(files, options.platform, yield* toolsFor(files))
      // Only the commit whose tree this is has a parent to compare against.
      const removals = commit === undefined || commit.tree !== demand.tree ? [] : yield* removed(commit, files)
      return answer(key, demand.tree, options.issuer, { ...inspection, removals })
    })
  const analyze: ObservationShape["analyze"] = (key, demand, commit) =>
    Effect.gen(function*() {
      const files = yield* filesOf(key, commit.tree)
      const changed = yield* Effect.mapError(
        git(["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "-z", commit.oid], {
          gitDir: options.gitDir
        }),
        () => new ObservationError({ reason: "missing_object", key })
      )
      const units = inspectionOf(files, options.platform, yield* toolsFor(files)).units
      return answer(key, demand.graph, options.issuer, {
        diffKnown: true,
        changedFiles: changed.split("\0").filter((path) => path.length > 0),
        units: units.map((unit) => ({
          unit: unit.id,
          durationMs: 0,
          values: Array.from({ length: HOST_FEATURE_COUNT }, () => null)
        })),
        assumptions: []
      })
    })
  const propose: ObservationShape["proposeTools"] = (key, demand, commit) =>
    Effect.gen(function*() {
      const files = yield* filesOf(key, commit.tree)
      const inventory = inventoryOf(files, yield* toolsFor(files))
      return yield* proposeTools(key, demand, inventory, options.issuer).pipe(
        Effect.provide(Layer.succeed(Toolbelt, toolbelt))
      )
    })
  return {
    inspect,
    analyze,
    proposeTools: propose
  }
}

/**
 * The observation port as a layer.
 *
 * @category layers
 * @since 1.0.0
 * @throws {never}
 */
export const layer = (observation: ObservationShape): Layer.Layer<Observation> =>
  Layer.succeed(Observation, observation)
