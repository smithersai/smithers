/**
 * Advisory scope for workspace checks, independent of per-file test scores.
 *
 * @since 1.0.0
 */

import { matchesGlob } from "@smthrs/targets/Analysis"
import { parse, type ParseError } from "jsonc-parser"
import { canonicalDigest, compareText } from "../chain/Math.ts"

/**
 * Only a packages decision is a filter. An empty argument list can mean
 * "run everything" to a task runner, so skipping is a separate decision.
 *
 * @category models
 * @since 1.0.0
 */
export type WorkspaceCheckSelection =
  | { readonly scope: "all" }
  | { readonly scope: "skip" }
  | { readonly scope: "packages"; readonly packages: ReadonlyArray<string> }

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const manifest = (text: string) => {
  try {
    const value: unknown = JSON.parse(text)
    if (record(value)) return value
  } catch {
    // An unreadable manifest cannot establish a safe ownership boundary.
  }
  return undefined
}

const validName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i

// Check shared inputs before applying exclusions. A package manager or
// compiler can change a consumer's inputs without changing its sources.
const sharedInputs = new Set([
  "package.json",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  ".npmrc",
  "npm-shrinkwrap.json",
  "package-lock.json",
  ".pnpmfile.cjs",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".yarnrc",
  ".yarnrc.yml",
  "yarn.lock",
  "turbo.json",
  "turbo.jsonc"
])

const invalidPath = (path: string) => /(^|\/)\.{0,2}(\/|$)|[\\\0]|^[a-z]:/i.test(path)

const sharedInput = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  return sharedInputs.has(name) || /^(?:ts|js)config(?:\..+)?\.json$/.test(name)
}

const globalInput = (path: string) => invalidPath(path) || sharedInput(path)

const installTrees = /(?:^|\/)(?:scripts?|patches|\.yarn|\.husky|\.github\/actions)(?:\/|$)/i

/**
 * Identify a prepared Bun or npm workspace across revisions. Supply a complete
 * snapshot of repository-relative paths to identities that cover mode and
 * content, and an environment identity covering the repository, toolchain,
 * platform, install command and relevant settings. List additional lifecycle
 * inputs explicitly. Use only for self-contained installs on trusted workers.
 *
 * A missing key always requires installation. A match predicts reuse only
 * while the worker still has the intact output of a successful install.
 * It never supplies evidence for a test or a required check.
 *
 * @category inference
 * @since 1.0.0
 */
export const workspaceInstallKey = (options: {
  readonly files: ReadonlyMap<string, string>
  readonly manager: "bun" | "npm"
  readonly environment: string
  readonly extraInputs: ReadonlyArray<string>
}): string | undefined => {
  const { files, manager, environment, extraInputs } = options
  const locks = manager === "bun" ? ["bun.lock", "bun.lockb"] : ["package-lock.json", "npm-shrinkwrap.json"]
  if (!environment.trim() || !files.has("package.json") || !locks.some((path) => files.has(path))) return undefined
  const inputs: Array<[string, string]> = []
  for (const [path, identity] of files) {
    if (invalidPath(path)) return undefined
    if (
      sharedInput(path) || installTrees.test(path) || /(?:^|\/)binding\.gyp$/i.test(path) ||
      extraInputs.some((glob) => matchesGlob(glob, path))
    ) {
      if (!identity) return undefined
      inputs.push([path, identity])
    }
  }
  inputs.sort(([a], [b]) => compareText(a, b))
  return canonicalDigest(["workspace-install-v1", manager, environment, inputs])
}

interface CheckInputs {
  readonly changed: ReadonlyArray<string>
  readonly exclude?: ReadonlyArray<string>
}

const inputs = ({ changed, exclude }: CheckInputs) =>
  changed.filter((path) => !exclude?.some((pattern) => matchesGlob(pattern, path)))

/**
 * Scope an independent per-file check such as lint. Pass repository-relative
 * paths, globs for eligible files and the current snapshot. Unknown paths,
 * deleted inputs and configuration changes widen the check. Pass returned
 * paths as individual arguments after the runner's end-of-options marker.
 *
 * @category inference
 * @since 1.0.0
 */
export const selectCheckFiles = (
  options: CheckInputs & {
    readonly files: Pick<ReadonlySet<string>, "has">
    readonly include: ReadonlyArray<string>
    readonly invalidate: ReadonlyArray<string>
  }
): { readonly scope: "all" | "skip" } | { readonly scope: "files"; readonly files: ReadonlyArray<string> } => {
  const all = { scope: "all" } as const
  if (options.changed.some((path) => globalInput(path) || options.invalidate.some((glob) => matchesGlob(glob, path)))) {
    return all
  }
  const files = new Set(inputs(options))
  for (const path of files) {
    if (!options.files.has(path) || !options.include.some((glob) => matchesGlob(glob, path))) return all
  }
  return files.size ? { scope: "files", files: Array.from(files).sort() } : { scope: "skip" }
}

interface WorkspaceInputs extends CheckInputs {
  readonly files: ReadonlyMap<string, string>
  readonly script: string
}

/**
 * Select the changed workspaces and transitive consumers that declare a script.
 * Supply a complete package.json snapshot, including the root, and both sides
 * of renames since the verified base. Unknown ownership widens to a full run.
 * Only exclude files known to be irrelevant to this particular check.
 *
 * Declared package dependencies cannot capture every implicit input. This is
 * an opt-in prediction, never verification or evidence of a cache hit.
 *
 * @category inference
 * @since 1.0.0
 */
export const selectWorkspaceChecks = (options: WorkspaceInputs): WorkspaceCheckSelection =>
  selectPackages(options, false)

/**
 * Plan a Turbo typecheck from the complete workspace manifest and tsconfig
 * snapshot, including the root turbo.json or turbo.jsonc if present.
 * Append the returned arguments to the regular Turbo invocation.
 * An empty array runs everything. Only undefined means there is no work.
 * Keep prerequisite tasks enabled so builds can produce referenced declarations.
 *
 * This is an opt-in prediction. Keep a full check for implicit dependencies
 * such as cross-package relative imports and generated inputs.
 *
 * @category inference
 * @since 1.0.0
 */
export const turboTypecheckFilters = (options: WorkspaceInputs): ReadonlyArray<string> | undefined => {
  const selection = selectPackages(options, true)
  if (selection.scope === "skip") return undefined
  return selection.scope === "all" ? [] : selection.packages.map((name) => "--filter=" + name)
}

/**
 * Replace a standalone `tsc -p <project> --noEmit` argument list on a trusted
 * persistent worker. The environment identifies the compiler, dependencies,
 * platform and effective configuration. Keep it stable across source revisions.
 * TypeScript validates inputs and diagnostics on every invocation.
 * Use an isolated state directory per worker. Keep project references,
 * `tsc -b`, declaration builds and compound package scripts intact.
 *
 * @category inference
 * @since 1.0.0
 */
export const incrementalTypecheckArgs = (options: {
  readonly project: string
  readonly environment: string
  readonly stateDirectory: string
}): ReadonlyArray<string> => {
  const { project, environment, stateDirectory } = options
  const args = ["--project", project, "--noEmit"]
  if (!environment.trim() || !stateDirectory.trim()) return args
  const key = canonicalDigest(["tsc-no-emit-v1", environment, project])
  return [...args, "--incremental", "--tsBuildInfoFile", stateDirectory + "/" + key + ".tsbuildinfo"]
}

const selectPackages = (options: WorkspaceInputs, types: boolean): WorkspaceCheckSelection => {
  const all = { scope: "all" } as const
  if (!options.script?.trim() || options.changed.some(globalInput)) return all
  if (types && options.changed.some((path) => /\.d\.[cm]?ts$/i.test(path))) return all
  if (types) {
    for (const name of ["turbo.json", "turbo.jsonc"]) {
      const source = options.files.get(name)
      if (source === undefined) continue
      const config = readConfig(source)
      if (!config || !record(config.tasks) || Object.hasOwn(config.tasks, "//#" + options.script)) return all
      const shared = config.globalDependencies
      if (shared !== undefined) {
        if (!Array.isArray(shared)) return all
        for (const glob of shared) {
          if (typeof glob !== "string" || options.changed.some((path) => matchesGlob(glob, path))) return all
        }
      }
    }
  }
  const changed = inputs(options)
  if (!changed.length) return { scope: "skip" }

  const root = manifest(options.files.get("package.json") ?? "")
  const declarations = root?.workspaces
  const patterns: unknown = record(declarations) ? declarations.packages : declarations
  const globs = types && Array.isArray(patterns)
    ? patterns.map((g: unknown) => typeof g === "string" ? g.replace(/^\.\//, "") : g)
    : patterns
  if (
    !Array.isArray(globs) ||
    !globs.every((g: unknown) => typeof g === "string" && /^[\w@*./-]+$/.test(g) && !globalInput(g))
  ) {
    return all
  }

  const owners = new Map<string, string>()
  const consumers = new Map<string, Array<string>>()
  const addConsumer = (dependency: string, name: string) => {
    const list = consumers.get(dependency) ?? []
    list.push(name)
    consumers.set(dependency, list)
  }
  const checks = new Set<string>()
  const names = new Set<string>()
  for (const [path, text] of options.files) {
    if (!path.endsWith("/package.json")) continue
    const dir = path.slice(0, -"/package.json".length)
    if (!globs.some((pattern: string) => matchesGlob(pattern, dir))) continue
    const pkg = manifest(text)
    if (!pkg || typeof pkg.name !== "string" || !validName.test(pkg.name) || names.has(pkg.name)) return all
    names.add(pkg.name)
    owners.set(dir, pkg.name)
    if (pkg.scripts !== undefined && !record(pkg.scripts)) return all
    if (pkg.scripts && Object.hasOwn(pkg.scripts, options.script)) {
      if (typeof pkg.scripts[options.script] !== "string") return all
      checks.add(pkg.name)
    }
    for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const dependencies = pkg[key]
      if (dependencies === undefined) continue
      if (!record(dependencies)) return all
      for (const [dependency, version] of Object.entries(dependencies)) {
        if (typeof version !== "string" || /^(?:file:|link:|portal:|workspace:.*[@/]|\.)/.test(version)) return all
        addConsumer(dependency, pkg.name)
        if (types && version.startsWith("npm:")) {
          const alias = /^npm:((?:@[^/]+\/)?[^@]+)(?:@|$)/.exec(version)?.[1]
          if (!alias || !validName.test(alias)) return all
          addConsumer(alias, pkg.name)
        }
      }
    }
  }

  if (types && !checks.size) return all
  const ownerOf = (path: string) => {
    let dir = path
    while (dir.includes("/")) {
      dir = dir.slice(0, dir.lastIndexOf("/"))
      const name = owners.get(dir)
      if (name) return name
    }
    return undefined
  }
  if (types) {
    for (const [path, text] of options.files) {
      if (!/(?:^|\/)tsconfig(?:\..+)?\.json$/i.test(path)) continue
      const consumer = ownerOf(path)
      if (!consumer) continue
      const dependencies = projectInputs(path, text, options.files, new Set())
      if (!dependencies) return all
      for (const file of dependencies) {
        const dependency = owners.get(file) ?? ownerOf(file)
        if (!dependency) return all
        if (dependency !== consumer) addConsumer(dependency, consumer)
      }
    }
  }

  const affected = new Set<string>()
  for (const path of changed) {
    const owner = ownerOf(path)
    if (!owner) return all
    affected.add(owner)
  }
  // Set iteration visits newly added consumers once, including through cycles
  // and packages which have no script of their own.
  for (const dependency of affected) {
    for (const name of consumers.get(dependency) ?? []) affected.add(name)
  }
  const packages = Array.from(affected).filter((name) => checks.has(name)).sort()
  if (packages.length && packages.length === checks.size) return all
  return packages.length ? { scope: "packages", packages } : { scope: "skip" }
}

const readConfig = (text: string) => {
  const errors: Array<ParseError> = []
  const config: unknown = parse(text, errors, { allowTrailingComma: true })
  return !errors.length && record(config) ? config : undefined
}

// Resolve against the declaring config without reading the host filesystem.
const projectPath = (path: string, input: unknown) => {
  if (typeof input !== "string" || !input || /^(?:\/|[a-z]:)|[\\\0]/i.test(input)) return undefined
  if (input.includes("${") || /[?*].*\/\.\.(?:\/|$)/.test(input)) return undefined
  const parts = path.split("/").slice(0, -1)
  for (const part of input.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return undefined
    } else if (part !== "." && part) parts.push(part)
  }
  return parts.join("/")
}

const projectInputs = (
  path: string,
  text: string,
  files: ReadonlyMap<string, string>,
  visiting: Set<string>,
  project = path
): ReadonlyArray<string> | undefined => {
  if (visiting.has(path)) return undefined
  visiting.add(path)
  const config = readConfig(text)
  if (!config) return undefined
  const paths: Array<unknown> = []
  if (config.references !== undefined) {
    if (!Array.isArray(config.references)) return undefined
    for (const ref of config.references) {
      if (!record(ref)) return undefined
      paths.push(ref.path)
    }
  }
  for (const key of ["files", "include"]) {
    const entries = config[key]
    if (entries === undefined) continue
    if (!Array.isArray(entries)) return undefined
    for (const entry of entries) paths.push(entry)
  }
  const compiler = config.compilerOptions
  if (compiler !== undefined) {
    if (!record(compiler) || compiler.baseUrl !== undefined || compiler.rootDirs !== undefined) return undefined
    if (compiler.paths !== undefined) {
      if (!record(compiler.paths)) return undefined
      for (const targets of Object.values(compiler.paths)) {
        if (!Array.isArray(targets)) return undefined
        for (const target of targets) paths.push(target)
      }
    }
  }
  const resolved: Array<string> = []
  for (const input of paths) {
    const prefix = "${configDir}/"
    const target = typeof input === "string" && input.startsWith(prefix)
      ? projectPath(project, input.slice(prefix.length))
      : projectPath(path, input)
    if (!target) return undefined
    resolved.push(target)
  }
  // Inherited paths are relative to the base config, even when it lives
  // outside every workspace. External presets come from the locked install.
  if (config.extends !== undefined) {
    const bases = Array.isArray(config.extends) ? config.extends : [config.extends]
    for (const base of bases) {
      if (typeof base !== "string" || !base) return undefined
      if (/^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w.-]+)*$/.test(base)) continue
      const relative = projectPath(path, base)
      if (!relative) return undefined
      const file = files.has(relative) ? relative : relative + ".json"
      const parent = files.get(file)
      if (parent === undefined) return undefined
      if (file.includes("/") && !sharedInput(file)) resolved.push(file)
      const inherited = projectInputs(file, parent, files, visiting, project)
      if (!inherited) return undefined
      for (const target of inherited) resolved.push(target)
    }
  }
  visiting.delete(path)
  return resolved
}
