/**
 * The local host's observation port: it inspects and analyzes a commit from
 * the host's private Git objects alone, and never runs repository code.
 *
 * An inspection reads the tree's paths and blob ids (`git ls-tree`), and the
 * text of only the files the plugins and the inventory read: manifests,
 * build scripts, Go sources, `package.json` and GitHub workflow files, each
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
 * `proposeTools` composes the allowlisted plugins through `PluginFlow`, with a
 * proposer that offers each plugin whose manifest the redacted brief lists.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Inspection, Unit } from "../chain/index.ts"
import { answer, canonicalDigest, compareText, HOST_FEATURE_COUNT, sortedUnique } from "../chain/index.ts"
import { type Brief, type Inventory, proposeTools, REGISTRY, Toolbelt } from "../execution/PluginFlow.ts"
import { Observation, ObservationError, type ObservationShape } from "../ports/index.ts"
import { git } from "./Git.ts"
import { makeToolbelt, planUnits, type Tree } from "./Languages.ts"
import { type Check, checksOf, isRunnable, isWorkflow, machineBlocker } from "./Workflows.ts"

export { type Check, checksOf } from "./Workflows.ts"

/**
 * The most bytes of one file an inspection reads.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_READ_BYTES = 256 * 1024

const MANIFESTS = new Set(REGISTRY.flatMap((plugin) => plugin.manifests))

const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".")

/**
 * Whether an inspection reads a file's text: what a plugin or the inventory reads.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const readsText = (path: string): boolean => {
  const base = baseOf(path)
  return MANIFESTS.has(base) || base === "package.json" || base === "build.rs" || path.endsWith(".go") ||
    isWorkflow(path)
}

/**
 * A tree's inventory as the tool belt reads it.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const inventoryOf = (tree: Tree): Inventory => ({
  files: [...tree.keys()].sort(compareText),
  commands: checksOf(tree).filter(isRunnable).map((check) => ({ id: check.id, cwd: check.cwd, run: check.run })),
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
 * Each check's blocker on `platform`, in the checks' order: its own blocker, else its runner's system
 * (a proven-inapplicable check needs no runner), then one `needs_blocked:<job>` per job its job `needs:`
 * that is blocked or may not run, directly or through another. A job in or behind a `needs:` cycle is
 * `needs_cycle`: GitHub runs neither.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const blockersOn = (checks: ReadonlyArray<Check>, platform: string): ReadonlyArray<string | null> => {
  const own = (check: Check): string | null =>
    check.blocker ??
      (check.condition === "no" ? null : machineBlocker(check.machine, platform))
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
 * The inspection of a tree: its units, one required obligation per check and the digests of what it read.
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const inspectionOf = (tree: Tree, platform: string): Inspection => {
  const checks = checksOf(tree)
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
  return {
    inventory: canonicalDigest(["inventory", inventoryOf(tree)]),
    labels: canonicalDigest(["labels", units.map((unit) => unit.id)]),
    platform: canonicalDigest(["platform", platform]),
    env: canonicalDigest(["env", "isolated"]),
    declarations,
    units,
    workflows,
    removals: []
  }
}

/**
 * The files of a tree in the host's private repository: each path with its text where an inspection reads it,
 * else its blob id (which is its content's identity).
 *
 * @category inspection
 * @since 1.0.0
 * @throws {never}
 */
export const readTree = (gitDir: string, tree: string) =>
  Effect.gen(function*() {
    const listing = yield* git(["ls-tree", "-r", "-z", "--full-tree", "-l", tree], { gitDir })
    const files = new Map<string, string>()
    for (const entry of listing.split("\0").filter((line) => line.length > 0)) {
      const tab = entry.indexOf("\t")
      const [mode, type, oid, size] = entry.slice(0, tab).split(/\s+/)
      const path = entry.slice(tab + 1)
      if (type !== "blob" || mode === "120000") continue
      const readable = readsText(path) && Number(size) <= MAX_READ_BYTES
      files.set(path, readable ? yield* git(["cat-file", "blob", oid!], { gitDir }) : `blob:${oid}`)
    }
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
  let lastTree: { readonly tree: string; readonly files: Tree } | null = null
  const toolbelt = makeToolbelt((brief) => Effect.succeed(proposeFromBrief(brief)))
  const filesOf = (key: string, tree: string) =>
    lastTree !== null && lastTree.tree === tree
      ? Effect.succeed(lastTree.files)
      : Effect.mapError(
        Effect.tap(readTree(options.gitDir, tree), (files) =>
          Effect.sync(() => {
            lastTree = { tree, files }
          })),
        () => new ObservationError({ reason: "missing_object", key })
      )
  const inspect: ObservationShape["inspect"] = (key, demand) =>
    Effect.map(
      filesOf(key, demand.tree),
      (files) => answer(key, demand.tree, options.issuer, inspectionOf(files, options.platform))
    )
  const analyze: ObservationShape["analyze"] = (key, demand, commit) =>
    Effect.gen(function*() {
      const files = yield* filesOf(key, commit.tree)
      const changed = yield* Effect.mapError(
        git(["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "-z", commit.oid], {
          gitDir: options.gitDir
        }),
        () => new ObservationError({ reason: "missing_object", key })
      )
      const units = inspectionOf(files, options.platform).units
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
      const inventory = inventoryOf(yield* filesOf(key, commit.tree))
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
