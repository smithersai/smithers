#!/usr/bin/env node
/**
 * Every import a workspace source makes must be declared by that workspace.
 *
 * pnpm links the whole workspace under one `node_modules`, so a package can
 * import a sibling it never declared and still resolve locally. A consumer who
 * installs the published tarball gets a module-not-found error instead. This
 * gate prevents package imports through unpublished workspace-relative
 * paths: a bare specifier must name a declared dependency, and a relative
 * specifier must not resolve into another workspace package's `src/`, which
 * a tarball consumer can only reach through that package's export map.
 *
 * Unpublished test files, config files, and package scripts may use
 * `devDependencies`; exports, bin entries and files-matched sources are runtime
 * modules regardless of directory names. Other imports require runtime, peer
 * or optional dependencies, or validated private adapters vendored into the distribution.
 *
 * It also enforces "Everything is a durable flow" in the root `AGENTS.md`: no
 * source file in any workspace member or any `.smithers` directory (tests,
 * scripts, Worker entries and flows included) imports another durable runtime
 * or model SDK in place of `@smthrs/flow`. See `banScopeFiles` in
 * `durable-runtime-ban.mjs` for the scope and `scanSource` there for the list.
 *
 * Run it with `pnpm exec smithers-build test '//packages/repo-targets:dependencyBoundaries'`, or
 * directly with `node packages/repo-targets/contracts/check-dependency-boundaries.mjs`.
 */
import { readFileSync } from "node:fs"
import { basename, dirname, join, matchesGlob, relative, resolve, sep } from "node:path"

import { privateEffectAdapters } from "../scripts/private-effect-adapters.mjs"
import { isMain, repoRoot, workspacePackages } from "../scripts/workspace-packages.mjs"
import {
  collectGraphFiles,
  collectSourceFiles,
  isDirectory,
  packageNameForSpecifier,
  readPackage,
  repositoryPath,
  sourceExtensions
} from "./dependency-boundary-files.mjs"
import {
  bannedImportMessage,
  banScopeFiles,
  knownDynamicLoads,
  knownLegacyFixtureImports,
  partitionBannedImports,
  scanSource
} from "./durable-runtime-ban.mjs"

// Resolved from this file, not from `process.cwd()`: the build system runs a
// target from the directory that owns it, and this gate is about the whole
// workspace.
// Membership comes from `pnpm-workspace.yaml` through the shared reader, so a
// package nested inside the product package it belongs to
// (`packages/smithers/flows/canonical`) is checked like any other. The
// declaration rule scans `packages/` and `apps/`, and the offline eval suites
// stay out of it: they are private, never published, and import the source of
// the package they measure directly, as they did when they lived under
// `evals/` (#4090). The durable-flow ban reads every member (`banScopeFiles`).
const scannedRoots = ["packages/", "apps/"]
const evalSuites = [
  "packages/smithers/agent/regression",
  "packages/smithers/agent/harness/benchmarks/"
]
const isEvalSuite = (dir) => evalSuites.some((suite) => suite.endsWith("/") ? dir.startsWith(suite) : dir === suite)

// Reach-throughs that predate the rule, as `file -> specifier`. Each is a
// debt: the target is either an `internal/*` module its package deliberately
// does not export, or an app source no export map covers. Remove the entry
// when the import moves to a package name; the gate fails on a stale entry so
// the list only shrinks.
const knownReachThroughs = new Set([
  "PACKAGE.ts -> ./apps/site/src/data/project.json"
])

/** @typedef {{ dir: string; name: string; manifestPath: string; manifest: Record<string, unknown>; inheritedRuntimeFiles?: ReadonlySet<string> }} WorkspacePackage */

/** @returns {WorkspacePackage[]} */
function findWorkspacePackages() {
  /** @type {WorkspacePackage[]} */
  const packages = []
  for (const member of workspacePackages(repoRoot)) {
    if (!scannedRoots.some((root) => member.dir.startsWith(root)) || isEvalSuite(member.dir)) continue
    const pkg = readPackage(member.dir.split("/").join(sep))
    if (pkg) packages.push(pkg)
  }
  const rootPackage = readPackage(".")
  if (rootPackage) packages.push(rootPackage)
  return packages.sort((a, b) => a.dir.localeCompare(b.dir))
}

/** @param {WorkspacePackage} pkg @param {Set<string>} [memberDirs] @returns {{ files: string[]; nestedPackageDirs: string[]; runtimeFiles: Set<string>; nestedRuntimeFiles: Map<string, Set<string>> }} */
export function filesForPackage(pkg, memberDirs = new Set()) {
  /** @type {string[]} */
  const files = []
  /** @type {string[]} */
  const nestedPackageDirs = []
  if (pkg.dir === ".") {
    // The root workspace's own sources live under scripts/, and it owns
    // every build-graph declaration in the tree.
    collectSourceFiles("scripts", files, nestedPackageDirs)
    collectGraphFiles("", memberDirs, files)
  } else if (isDirectory(join(repoRoot, pkg.dir, "src"))) {
    collectSourceFiles(join(pkg.dir, "src"), files, nestedPackageDirs)
  } else {
    // Some workspaces have no src/ and keep their sources at the package root.
    // Scan the whole package dir; the recursive collector already skips
    // node_modules, dist, and coverage.
    collectSourceFiles(pkg.dir, files, nestedPackageDirs)
  }
  // Executable code may ship beside src, including bin and exported test support.
  const candidates = [...files]
  const children = [...nestedPackageDirs]
  if (pkg.dir !== "." && isDirectory(join(repoRoot, pkg.dir, "src"))) {
    collectSourceFiles(pkg.dir, candidates, children)
  }
  const nestedSources = new Map()
  for (const child of new Set(children)) {
    const childSources = []
    collectSourceFiles(child, childSources)
    nestedSources.set(child, childSources)
    candidates.push(...childSources)
  }
  const runtimeFiles = publicationClosure(pkg, [...new Set(candidates)])
  const nestedRuntimeFiles = new Map()
  for (const [child, childSources] of nestedSources) {
    const selected = new Set(childSources.filter((file) => runtimeFiles.has(file)))
    if (selected.size > 0) {
      nestedPackageDirs.push(child)
      nestedRuntimeFiles.set(child, selected)
    }
  }
  return {
    files: [...new Set([...files, ...runtimeFiles])]
      .filter((file) => !children.some((child) => file.startsWith(child + sep))).sort(),
    nestedPackageDirs: [...new Set(nestedPackageDirs)].sort(),
    runtimeFiles,
    nestedRuntimeFiles
  }
}

/**
 * The workspace package whose `src/` a relative specifier resolves into, or
 * null when it stays outside every package source tree.
 *
 * `../../../packages/smithers/flows/plan/src/Plan.ts` from `.smithers/flows/bench/gate/corpus.mjs`
 * names `packages/smithers/flows/plan`; `../plan/PACKAGE.ts` from a sibling
 * build-graph declaration names nothing, because declarations are root-owned
 * and sit outside `src/`; `./src/index.ts` from `packages/repo-targets/PACKAGE.ts`
 * names nothing, because a declaration may load the package it sits in. The
 * caller decides whether the importing package is the same one; only a
 * different owner is a reach-through.
 *
 * @param {string} file Repo-relative path of the importing file.
 * @param {string} specifier
 * @param {Iterable<string>} packageDirs Repo-relative workspace package directories.
 * @returns {string | null}
 */
export function packageSourceReachedBy(file, specifier, packageDirs) {
  if (!specifier.startsWith(".")) return null
  const target = repositoryPath(relative(repoRoot, resolve(repoRoot, dirname(file), specifier)))
  if (target.startsWith("..")) return null
  let owner = null
  for (const dir of packageDirs) {
    if (target.startsWith(`${repositoryPath(dir)}/src/`) && (owner === null || dir.length > owner.length)) owner = dir
  }
  if (owner !== null && basename(file) === "PACKAGE.ts" && repositoryPath(owner) === repositoryPath(dirname(file))) {
    return null
  }
  return owner
}

/** @type {Map<string, ReturnType<typeof scanSource>>} */
const scans = new Map()

/** Each file is parsed once, whichever check reads it first. @param {string} file */
function scanFile(file) {
  let scan = scans.get(file)
  if (scan === undefined) {
    scan = scanSource(file, readFileSync(join(repoRoot, file), "utf8"))
    scans.set(file, scan)
  }
  return scan
}

/** @param {Record<string, unknown>} manifest @param {string} section */
function dependencyNames(manifest, section) {
  const deps = manifest[section]
  return deps && typeof deps === "object" && !Array.isArray(deps) ? new Set(Object.keys(deps)) : new Set()
}

/** All paths in a conditional export map or a bin declaration. */
const publicationPaths = (value) =>
  typeof value === "string" ?
    [value] :
    value !== null && typeof value === "object"
    ? Object.values(value).flatMap(publicationPaths)
    : []

/** A publication pattern can name a file, a directory, or a glob of either. */
const publicationMatch = (file, raw) => {
  const pattern = raw.replace(/^\.\//, "").replace(/\/$/, "")
  const parts = file.split("/")
  return parts.some((_, index) => matchesGlob(parts.slice(0, index + 1).join("/"), pattern))
}

/** Whether the manifest ships this source, regardless of its directory name. */
function isPublishedFile(file, pkg) {
  if (pkg === undefined || pkg.manifest.private === true) return false
  const path = repositoryPath(relative(pkg.dir, file))
  if (path.startsWith("../")) return false
  const manifest = pkg.manifest
  // Node export targets use string substitution: "*" also spans directories.
  const exported = [...publicationPaths(manifest.exports), ...publicationPaths(manifest.publishConfig?.exports)]
  if (
    exported.some((target) =>
      new RegExp("^" + target.replace(/^\.\//, "").split("*").map(RegExp.escape).join(".*") + "$").test(path)
    )
  ) return true
  const entries = [manifest.main, manifest.module, ...publicationPaths(manifest.bin)]
  if (entries.some((pattern) => typeof pattern === "string" && publicationMatch(path, pattern))) return true
  let included = false
  for (const pattern of manifest.files ?? ["**"]) {
    const excluded = pattern.startsWith("!")
    if (publicationMatch(path, excluded ? pattern.slice(1) : pattern)) included = !excluded
  }
  return included
}

/** Runtime roots also own the local support modules their imports reach. */
function publicationClosure(pkg, files) {
  const candidates = new Set(files)
  const shipped = new Set(files.filter((file) => pkg.inheritedRuntimeFiles?.has(file) || isPublishedFile(file, pkg)))
  const pending = [...shipped]
  while (pending.length > 0) {
    const file = pending.shift()
    for (const specifier of scanFile(file).specifiers) {
      if (!specifier.startsWith(".")) continue
      const target = relative(repoRoot, resolve(repoRoot, dirname(file), specifier))
      // Source imports can name their emitted JavaScript extension.
      const stem = target.replace(/\.[cm]?js$/, "")
      for (
        const candidate of [
          target,
          ...[...sourceExtensions].flatMap((extension) => [stem + extension, join(target, "index" + extension)])
        ]
      ) {
        if (candidates.has(candidate) && !shipped.has(candidate)) {
          shipped.add(candidate)
          pending.push(candidate)
        }
      }
    }
  }
  return shipped
}

/**
 * True for a file that only ever runs from a workspace install: tests, configs,
 * package scripts, and build-graph declarations. Such a file may use
 * `devDependencies`; a shipped source file may not.
 *
 * `PACKAGE.ts` is a declaration the build CLI loads with the root install, and
 * no tarball contains one.
 *
 * @param {string} file
 * @param {WorkspacePackage} [pkg]
 * @param {ReadonlySet<string>} [runtimeFiles]
 */
export function isDevOnlyFile(file, pkg, runtimeFiles = new Set()) {
  if (runtimeFiles.has(file) || isPublishedFile(file, pkg)) return false
  const base = basename(file)
  const parts = repositoryPath(file).split("/")
  return (
    parts.includes("test") ||
    parts.includes("tests") ||
    parts.includes("__tests__") ||
    parts.includes("__type-tests__") ||
    parts.includes("scripts") ||
    base === "PACKAGE.ts" ||
    base.includes(".test.") ||
    base.includes(".spec.") ||
    base.endsWith(".config.ts") ||
    base.endsWith(".config.js")
  )
}

/**
 * The dependency names a package's files may import.
 *
 * The runtime/dev split exists so a published tarball never imports something
 * a consumer's install does not fetch. A `private: true` workspace publishes no
 * tarball and always runs from the workspace install, so for one of those the
 * split carries no meaning and every declared section counts as runtime.
 * Private Effect adapters are pinned build inputs whose emitted imports are
 * relocated into the tarball, so their validated declarations count too.
 * An optional adapter peer is named in `peerDependenciesMeta` alone (#3839),
 * so an optional entry there is a declared peer of any version.
 *
 * @param {WorkspacePackage} pkg
 */
export function dependencySets(pkg) {
  const declared = new Set([
    ...dependencyNames(pkg.manifest, "dependencies"),
    ...dependencyNames(pkg.manifest, "peerDependencies"),
    ...dependencyNames(pkg.manifest, "optionalDependencies"),
    ...Object.entries(pkg.manifest.peerDependenciesMeta ?? {}).filter(([, meta]) => meta?.optional === true).map((
      [name]
    ) => name),
    ...privateEffectAdapters(pkg.manifest)
  ])
  const dev = new Set([...declared, ...dependencyNames(pkg.manifest, "devDependencies")])
  const runtime = pkg.manifest.private === true ? dev : declared
  return { runtime, dev, published: declared }
}

function main() {
  const workspacePackages = findWorkspacePackages()
  const workspaceNames = new Set(workspacePackages.map((pkg) => pkg.name))
  const memberDirs = new Set(workspacePackages.map((pkg) => pkg.dir).filter((dir) => dir !== "."))
  /** @type {Array<{ file: string; specifier: string; packageName: string; section: "dependencies" | "devDependencies" }>} */
  const violations = []
  /** @type {Array<{ file: string; specifier: string; packageDir: string }>} */
  const reachThroughs = []
  /** @type {Set<string>} */
  const seenReachThroughs = new Set()
  const rootPackage = workspacePackages.find((pkg) => pkg.dir === ".")
  const banScope = banScopeFiles(rootPackage === undefined ? [] : filesForPackage(rootPackage, memberDirs).files)

  const packageQueue = [...workspacePackages]
  let checkedPackageCount = 0
  while (packageQueue.length > 0) {
    const pkg = packageQueue.shift()
    checkedPackageCount += 1
    const { files, nestedPackageDirs, runtimeFiles, nestedRuntimeFiles } = filesForPackage(pkg, memberDirs)
    for (const nestedDir of nestedPackageDirs) {
      const nestedPkg = readPackage(nestedDir)
      if (nestedPkg) {
        nestedPkg.inheritedRuntimeFiles = nestedRuntimeFiles.get(nestedDir)
        packageQueue.push(nestedPkg)
      }
    }
    const deps = dependencySets(pkg)
    for (const file of files) {
      const devOnly = isDevOnlyFile(file, pkg, runtimeFiles)
      const allowed = devOnly ? deps.dev : runtimeFiles.has(file) ? deps.published : deps.runtime
      const expectedSection = devOnly ? "devDependencies" : "dependencies"
      for (const specifier of scanFile(file).specifiers) {
        const reached = packageSourceReachedBy(file, specifier, memberDirs)
        if (reached !== null && reached !== pkg.dir) {
          const key = `${repositoryPath(file)} -> ${specifier}`
          if (knownReachThroughs.has(key)) seenReachThroughs.add(key)
          else reachThroughs.push({ file, specifier, packageDir: reached })
          continue
        }
        const packageName = packageNameForSpecifier(specifier)
        if (!packageName || packageName === pkg.name) continue
        if (allowed.has(packageName)) continue
        // A published CLI bin shim that runs compiled `dist/` in tarballs and only
        // loads `vibelang/register` inside a source checkout (`existsSync("../src/...")`)
        // keeps `vibelang` in `devDependencies` so npm consumers never pull the compiler.
        if (
          specifier === "vibelang/register" &&
          deps.dev.has("vibelang") &&
          file.split(sep).includes("bin") &&
          /\bif\s*\(\s*checkout\s*\)\s*await\s+import\s*\(\s*["']vibelang\/register["']\s*\)/.test(
            readFileSync(join(repoRoot, file), "utf8")
          )
        ) continue
        violations.push({ file, specifier, packageName, section: expectedSection })
      }
    }
  }

  const staleReachThroughs = [...knownReachThroughs].filter((key) => !seenReachThroughs.has(key))
  const bans = partitionBannedImports(
    [...banScope].sort().flatMap((file) => scanFile(file).banned),
    new Set([...knownLegacyFixtureImports, ...knownDynamicLoads])
  )
  if (bans.violations.length > 0 || bans.stale.length > 0) {
    console.error("Dependency boundary check failed: banned durable runtimes imported.\n")
    for (const entry of bans.violations) console.error(bannedImportMessage(entry))
    for (const key of bans.stale) {
      const list = knownDynamicLoads.has(key) ? "knownDynamicLoads" : "knownLegacyFixtureImports"
      console.error(`- ${list} entry "${key}" no longer matches an import; remove it from the gate.`)
    }
    console.error("")
    process.exitCode = 1
  }
  if (violations.length > 0 || reachThroughs.length > 0 || staleReachThroughs.length > 0) {
    console.error("Dependency boundary check failed: undeclared imports found.\n")
    for (const violation of violations) {
      const workspaceHint = workspaceNames.has(violation.packageName) ? "workspace dependency" : "dependency"
      console.error(
        `- ${repositoryPath(violation.file)} imports ${violation.specifier}; ` +
          `declare ${violation.packageName} as a ${workspaceHint} in ${violation.section}.`
      )
    }
    for (const reach of reachThroughs) {
      const name = readPackage(reach.packageDir)?.name ?? reach.packageDir
      console.error(
        `- ${repositoryPath(reach.file)} imports ${reach.specifier}, ` +
          `which resolves inside ${repositoryPath(reach.packageDir)}/src; import ${name} by package name through its export map.`
      )
    }
    for (const key of staleReachThroughs) {
      console.error(`- knownReachThroughs entry "${key}" no longer matches an import; remove it from the gate.`)
    }
    process.exitCode = 1
  } else if (process.exitCode !== 1) {
    console.log(
      `Dependency boundary check passed for ${checkedPackageCount} package(s); ` +
        `${banScope.size} source files import no banned durable runtime.`
    )
  }
}

if (isMain(import.meta)) {
  main()
}
