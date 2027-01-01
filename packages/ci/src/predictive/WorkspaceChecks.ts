/**
 * Advisory scope for workspace checks, independent of per-file test scores.
 *
 * @since 1.0.0
 */

import { matchesGlob } from "@smthrs/targets/Analysis"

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

const globalInput = (path: string) => {
  if (/(^|\/)\.{0,2}(\/|$)|[\\\0]|^[a-z]:/i.test(path)) return true
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  return sharedInputs.has(name) || /^(?:ts|js)config(?:\..+)?\.json$/.test(name)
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
export const selectWorkspaceChecks = (
  options: CheckInputs & {
    readonly files: ReadonlyMap<string, string>
    readonly script: string
  }
): WorkspaceCheckSelection => {
  const all = { scope: "all" } as const
  if (!options.script || options.changed.some(globalInput)) return all
  const changed = inputs(options)
  if (!changed.length) return { scope: "skip" }

  const root = manifest(options.files.get("package.json") ?? "")
  const declarations = root?.workspaces
  const globs: unknown = record(declarations) ? declarations.packages : declarations
  if (
    !Array.isArray(globs) ||
    !globs.every((g: unknown) => typeof g === "string" && /^[\w@*./-]+$/.test(g) && !globalInput(g))
  ) {
    return all
  }

  const owners = new Map<string, string>()
  const consumers = new Map<string, Array<string>>()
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
        const list = consumers.get(dependency) ?? []
        list.push(pkg.name)
        consumers.set(dependency, list)
      }
    }
  }

  const affected = new Set<string>()
  for (const path of changed) {
    let dir = path
    let owner: string | undefined
    while (!owner && dir.includes("/")) {
      dir = dir.slice(0, dir.lastIndexOf("/"))
      owner = owners.get(dir)
    }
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
