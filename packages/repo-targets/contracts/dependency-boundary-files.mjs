/**
 * The source files the dependency-boundary gate reads, and how a file and an
 * import are named in its reports.
 *
 * `check-dependency-boundaries.mjs` walks each package's sources with
 * {@link collectSourceFiles} and the build-graph declarations with
 * {@link collectGraphFiles}. `durable-runtime-ban.mjs` walks the same trees,
 * `.smithers` directories included.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs"
import { builtinModules } from "node:module"
import { basename, extname, join, sep } from "node:path"

import { repoRoot } from "../scripts/workspace-packages.mjs"

/** Repository comparisons and diagnostics use slashes. On POSIX a backslash is a filename character. */
export const repositoryPath = (file, separator = sep) => separator === "/" ? file : file.replaceAll(separator, "/")

// These are source excerpts displayed by the decision queue, not modules the
// maintainer app loads (e1efaba2 and 0c455cbe). Keep the exception at its exact
// data roots: executable app code and other packages' fixtures remain checked.
const reviewSnapshotRoots = [
  "apps/maintainer-site/queue/before/",
  "apps/maintainer-site/test/fixtures/"
]

// VibeLang sources (`.vibe`) import like TypeScript ones and are read the same way.
export const sourceExtensions = new Set([".js", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".vibe", ".vibex"])
const ignoredDirs = new Set([
  ".alchemy",
  ".flows",
  ".git",
  ".jj",
  ".claude",
  ".smithers",
  ".turbo",
  ".worktrees",
  "worktrees",
  "coverage",
  "dist",
  "eval-runs",
  "node_modules",
  "target",
  "tmp"
])
// The durable-flow ban reads every `.smithers` directory too: file flows live
// at `.smithers/flows/<name>/flow.ts`, inside an app or package as much as at
// the root. It skips only the run state a flow writes there.
const banIgnoredDirs = new Set([...ignoredDirs].filter((dir) => dir !== ".smithers"))
const smithersStateDirs = new Set(["cache", "executions", "runs"])
const builtinPackages = new Set(["bun", ...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)])

/** @param {string} path */
function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

/** @param {string} path */
export function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** @param {string} dir */
export function readPackage(dir) {
  const manifestPath = join(repoRoot, dir, "package.json")
  if (!existsSync(manifestPath)) return null
  const manifest = readJson(manifestPath)
  if (!manifest?.name || typeof manifest.name !== "string") return null
  return { dir, name: manifest.name, manifestPath, manifest }
}

/**
 * @param {string} dir
 * @param {string[]} out
 * @param {string[]} [nestedPackageDirs]
 * @param {{ ban?: boolean }} [options] `ban` walks `.smithers` directories, for the durable-flow ban.
 */
export function collectSourceFiles(dir, out, nestedPackageDirs, options = {}) {
  if (reviewSnapshotRoots.some((root) => `${repositoryPath(dir)}/`.startsWith(root))) return
  const absDir = join(repoRoot, dir)
  if (!isDirectory(absDir)) return
  const ignored = options.ban ? banIgnoredDirs : ignoredDirs
  for (const entry of readdirSync(absDir)) {
    if (ignored.has(entry)) continue
    if (basename(dir) === ".smithers" && smithersStateDirs.has(entry)) continue
    const child = join(dir, entry)
    const absChild = join(repoRoot, child)
    // Skip symlinks before stat-following can recurse through workspace cycles
    // or crash on dangling local artifacts left by workflow runs.
    let stats
    try {
      stats = lstatSync(absChild)
    } catch {
      continue
    }
    if (stats.isSymbolicLink()) continue
    if (stats.isDirectory()) {
      // A nested package.json with a name marks a standalone package (a
      // template, fixture, or shipped plugin). Its files are checked against
      // its own manifest, not the enclosing workspace's.
      if (nestedPackageDirs && readPackage(child)) {
        nestedPackageDirs.push(child)
        continue
      }
      collectSourceFiles(child, out, nestedPackageDirs, options)
      continue
    }
    if (!stats.isFile()) continue
    // Build-graph declarations belong to the root workspace, not the package
    // they sit in: the build CLI loads them from the repository root against
    // the root install. `collectGraphFiles` gives them to the root package.
    if (entry === "PACKAGE.ts") continue
    if (!/(?:\.d\.vibex?\.ts|\.vibex?\.text\.d\.ts)$/.test(entry) && sourceExtensions.has(extname(entry))) {
      out.push(child)
    }
  }
}

/**
 * Collects every build-graph declaration in the tree, so the root workspace
 * checks them against the root manifest.
 *
 * The build CLI loads every `PACKAGE.ts` from the repository root against the
 * root install, which is why an app's declaration may import
 * `@smthrs/targets` without the app declaring it. Declarations inside a
 * scaffolding template describe the app the template generates, not this
 * repository, so a directory holding a manifest that is not a workspace member
 * is not descended into.
 *
 * @param {string} dir Repo-relative POSIX path, or "" for the repository root.
 * @param {Set<string>} memberDirs Repo-relative directories of workspace members.
 * @param {string[]} out
 */
export function collectGraphFiles(dir, memberDirs, out) {
  const absDir = join(repoRoot, dir === "" ? "." : dir)
  if (!isDirectory(absDir)) return
  for (const entry of readdirSync(absDir)) {
    if (ignoredDirs.has(entry)) continue
    const child = dir === "" ? entry : join(dir, entry)
    const absChild = join(repoRoot, child)
    let stats
    try {
      stats = lstatSync(absChild)
    } catch {
      continue
    }
    if (stats.isSymbolicLink()) continue
    if (stats.isDirectory()) {
      const foreignProject = existsSync(join(absChild, "package.json")) &&
        !memberDirs.has(child) &&
        ![...memberDirs].some((member) => member.startsWith(`${child}${sep}`))
      if (foreignProject) continue
      collectGraphFiles(child, memberDirs, out)
      continue
    }
    if (entry === "PACKAGE.ts") out.push(child)
  }
}

/** @param {string} specifier */
export function packageNameForSpecifier(specifier) {
  if (
    !specifier ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("~/") ||
    // A colon never appears in an npm package name: `node:`, `bun:`, `astro:`,
    // Vite's `virtual:` and a build plugin's own scheme are host modules.
    /^[a-z][a-z0-9+.-]*:/i.test(specifier)
  ) {
    return null
  }
  if (builtinPackages.has(specifier)) return null
  const parts = specifier.split("/")
  if (specifier.startsWith("@")) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier
  }
  return parts[0] ?? null
}
