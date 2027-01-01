/**
 * The allowlisted language plugins, the optimistic ("loose") TypeScript
 * overlay and its static violation scanner.
 *
 * Every plugin plans units the same way: a unit per directory holding one of
 * its manifests, keyed by the plugin and the content of the files under it,
 * so no key is ever shared across languages. A unit that consumes a native
 * artifact another unit produces depends on it, whatever either language is:
 * there is no rule for any pair of languages. A command no plugin covers stays
 * one coarse unit.
 *
 * The loose overlay proposes to omit a strict dependency a module never
 * imports statically, but only from a module the scanner finds free of
 * computed access, dynamic import, `eval`, `Function`, `Proxy` and computed
 * `process.env` reads; a module with any of them is widened before anything
 * is pruned. The strict graph stays a superset of the overlay.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import type { Assumption } from "../chain/index.ts"
import { canonicalDigest, compareText, sortedUnique } from "../chain/index.ts"
import {
  type Brief,
  type Candidate,
  integrityOf,
  type Inventory,
  MANIFESTS,
  type PluginManifest,
  type ShadowReport,
  ToolbeltError,
  type ToolbeltShape
} from "../execution/PluginFlow.ts"

/**
 * A tree: each file's path and text.
 *
 * @category models
 * @since 1.0.0
 */
export type Tree = ReadonlyMap<string, string>

/**
 * One planned unit.
 *
 * @category models
 * @since 1.0.0
 */
export interface LanguageUnit {
  readonly id: string
  readonly plugin: string
  readonly root: string
  readonly inputs: string
  readonly produces: ReadonlyArray<string>
  readonly consumes: ReadonlyArray<string>
  readonly deps: ReadonlyArray<string>
}

/**
 * A plugin implementation: its manifest and the native artifacts a root produces and consumes.
 *
 * @category models
 * @since 1.0.0
 */
export interface LanguagePlugin {
  readonly manifest: PluginManifest
  readonly artifacts: (tree: Tree, root: string) => {
    readonly produces: ReadonlyArray<string>
    readonly consumes: ReadonlyArray<string>
  }
}

const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".")
const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
const under = (root: string, path: string): boolean => root === "." || path === root || path.startsWith(`${root}/`)
const filesUnder = (tree: Tree, root: string) => [...tree.keys()].filter((path) => under(root, path)).sort(compareText)
const matches = (text: string, pattern: RegExp): ReadonlyArray<string> =>
  [...text.matchAll(pattern)].map((match) => match[1]!)

const none = () => ({ produces: [], consumes: [] })

// Cargo: a cdylib or staticlib crate produces `lib<name>`; `cargo:rustc-link-lib` in a build script consumes one.
const cargo = (tree: Tree, root: string) => {
  const manifest = tree.get(root === "." ? "Cargo.toml" : `${root}/Cargo.toml`)!
  const name = matches(manifest, /^\s*name\s*=\s*"([^"]+)"/gm)[0]
  const native = /crate-type\s*=\s*\[[^\]]*"(?:cdylib|staticlib)"/.test(manifest)
  const consumes = filesUnder(tree, root).filter((path) => baseOf(path) === "build.rs")
    .flatMap((path) => matches(tree.get(path)!, /cargo:rustc-link-lib=(?:[a-z]+=)?([A-Za-z0-9_]+)/g))
  return { produces: native && name !== undefined ? [`lib${name}`] : [], consumes: consumes.map((lib) => `lib${lib}`) }
}

// Go: a `package main` with exported C symbols produces `lib<module leaf>`; `#cgo LDFLAGS: -l<name>` consumes one.
const go = (tree: Tree, root: string) => {
  const mod = tree.get(root === "." ? "go.mod" : `${root}/go.mod`) ?? ""
  const leaf = matches(mod, /^module\s+(\S+)/gm)[0]?.split("/").pop()
  const sources = filesUnder(tree, root).filter((path) => path.endsWith(".go")).map((path) => tree.get(path)!)
  const exported = sources.some((text) => /^package main\b/m.test(text) && /^\/\/export \w+/m.test(text))
  const consumes = sources.flatMap((text) => matches(text, /#cgo LDFLAGS:[^\n]*?-l([A-Za-z0-9_]+)/g))
  return {
    produces: exported && leaf !== undefined ? [`lib${leaf}`] : [],
    consumes: consumes.map((lib) => `lib${lib}`)
  }
}

const artifactsById: Readonly<Record<string, LanguagePlugin["artifacts"]>> = {
  "rust-cargo": cargo,
  "go-workspace": go
}

/**
 * Every plugin implementation this host holds, one per allowlisted manifest.
 *
 * @category constants
 * @since 1.0.0
 */
export const PLUGINS: ReadonlyArray<LanguagePlugin> = MANIFESTS.map((manifest) => ({
  manifest,
  artifacts: artifactsById[manifest.id] ?? none
}))

/**
 * The directories holding one of a plugin's manifests.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const rootsOf = (plugin: LanguagePlugin, files: Iterable<string>): ReadonlyArray<string> =>
  sortedUnique([...files].filter((path) => plugin.manifest.manifests.includes(baseOf(path))).map(dirOf))

/**
 * Plan a tree's units: language units per detected root, then a coarse unit for each command no root covers.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const planUnits = (tree: Tree, commands: Inventory["commands"]): ReadonlyArray<LanguageUnit> => {
  const planned = PLUGINS.flatMap((plugin) =>
    rootsOf(plugin, tree.keys()).map((root) => {
      const content = filesUnder(tree, root).map((path) => [path, canonicalDigest(tree.get(path))])
      return {
        id: `${plugin.manifest.id}:${root}`,
        plugin: plugin.manifest.id,
        root,
        inputs: canonicalDigest([plugin.manifest.id, plugin.manifest.version, content]),
        ...plugin.artifacts(tree, root)
      }
    })
  )
  const coarse = commands.filter((command) => !planned.some((unit) => under(unit.root, command.cwd))).map((
    command
  ) => ({
    id: `coarse:${command.id}`,
    plugin: "coarse",
    root: command.cwd,
    inputs: canonicalDigest(["coarse", command, filesUnder(tree, command.cwd).map((path) => [path, tree.get(path)])]),
    produces: [],
    consumes: []
  }))
  return [...planned, ...coarse].map((unit) => ({
    ...unit,
    deps: planned.filter((other) => other.id !== unit.id && other.produces.some((a) => unit.consumes.includes(a)))
      .map((other) => other.id)
  }))
}

/**
 * The units a change must run: every unit new or changed since `before`, and everything that depends on one.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const affected = (
  before: ReadonlyArray<LanguageUnit>,
  after: ReadonlyArray<LanguageUnit>
): ReadonlyArray<string> => {
  const previous = new Map(before.map((unit) => [unit.id, unit.inputs]))
  const chosen = new Set(after.filter((unit) => previous.get(unit.id) !== unit.inputs).map((unit) => unit.id))
  let grew = true
  while (grew) {
    grew = false
    for (const unit of after) {
      if (!chosen.has(unit.id) && unit.deps.some((dep) => chosen.has(dep))) {
        chosen.add(unit.id)
        grew = true
      }
    }
  }
  return [...chosen].sort(compareText)
}

/**
 * One construct the loose overlay cannot follow statically.
 *
 * @category models
 * @since 1.0.0
 */
export interface Violation {
  readonly kind: "computed_access" | "dynamic_import" | "eval" | "function_constructor" | "proxy" | "env_computed"
  readonly line: number
}

const VIOLATIONS: ReadonlyArray<readonly [Violation["kind"], RegExp]> = [
  ["env_computed", /process\.env\s*\[/g],
  ["computed_access", /[\w$)\]]\s*\[\s*(?!\d)[A-Za-z_$][\w$.]*\s*\]/g],
  ["dynamic_import", /\bimport\s*\(\s*(?!["'`][^"'`$]*["'`]\s*\))/g],
  ["eval", /\beval\s*\(/g],
  ["function_constructor", /\bnew\s+Function\b|\bFunction\s*\(/g],
  ["proxy", /\bnew\s+Proxy\b|\bProxy\./g]
]

// Blank comments and string contents, keeping line breaks, so a construct inside either is not code.
const codeOf = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (text) => text.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "")
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, "\"\"")

/**
 * Every violation in a module's source, in order.
 *
 * @category overlay
 * @since 1.0.0
 * @throws {never}
 */
export const scanSource = (source: string): ReadonlyArray<Violation> => {
  const code = codeOf(source)
  const lineAt = (index: number) => code.slice(0, index).split("\n").length
  return VIOLATIONS.flatMap(([kind, pattern]) =>
    [...code.matchAll(pattern)].map((match) => ({ kind, line: lineAt(match.index) }))
  )
    .sort((a, b) => a.line - b.line || compareText(a.kind, b.kind))
}

/**
 * The static import specifiers of a module.
 *
 * @category overlay
 * @since 1.0.0
 * @throws {never}
 */
export const importsOf = (source: string): ReadonlyArray<string> =>
  sortedUnique(matches(source, /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g))

/**
 * The guard interface version an assumption is bound to.
 *
 * @category constants
 * @since 1.0.0
 */
export const GUARD_ABI = "smithers-vm-guard/1"

/**
 * Propose the loose overlay of one module: omit the strict dependencies it never imports, or widen when it holds
 * a construct the scanner cannot follow.
 *
 * @category overlay
 * @since 1.0.0
 * @throws {never}
 */
export const looseOverlay = (module: {
  readonly id: string
  readonly source: string
  readonly deps: ReadonlyArray<string>
  readonly resolve: (specifier: string) => string | null
}): Assumption | null => {
  const imported = new Set(importsOf(module.source).map(module.resolve))
  const omits = module.deps.filter((dep) => !imported.has(dep))
  if (omits.length === 0) return null
  const violations = scanSource(module.source)
  return {
    id: canonicalDigest(["assumption", module.id, omits, canonicalDigest(module.source)]),
    scope: canonicalDigest(["scope", module.id, module.source]),
    site: module.id,
    omits,
    guard: canonicalDigest(["guard", GUARD_ABI, module.id]),
    coverage: canonicalDigest(["coverage", module.deps]),
    status: violations.length === 0 ? "proposed" : "violated_static"
  }
}

/**
 * A tool belt over the plugins this host holds and the given agent.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const makeToolbelt = (propose: (brief: Brief) => Effect.Effect<string, ToolbeltError>): ToolbeltShape => ({
  propose,
  installed: (id, version) =>
    Effect.succeed(
      (() => {
        const plugin = PLUGINS.find((candidate) =>
          candidate.manifest.id === id && candidate.manifest.version === version
        )
        return plugin === undefined ? null : integrityOf(plugin.manifest)
      })()
    ),
  shadow: (candidate: Candidate, inventory: Inventory) =>
    Effect.gen(function*() {
      const plugin = PLUGINS.find((found) => found.manifest.id === candidate.pluginId)
      if (plugin === undefined) return yield* new ToolbeltError({ reason: `not installed: ${candidate.pluginId}` })
      const inScope = (path: string) =>
        candidate.scope === "." || candidate.scope === "**" || under(candidate.scope.replace(/\/?\*.*$/, ""), path)
      const roots = plugin.manifest.id === "coarse"
        ? inventory.commands.map((command) => command.cwd)
        : rootsOf(plugin, inventory.files.filter(inScope))
      const covered = inventory.commands.filter((command) => roots.some((root) => under(root, command.cwd)))
      const report: ShadowReport = {
        covered: covered.map((command) => command.id),
        facts: roots.length === 0 ? [] : [plugin.manifest.factKinds[0]!]
      }
      return report
    })
})
