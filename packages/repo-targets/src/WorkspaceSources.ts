/**
 * The sources of the workspace packages one package reaches, as file groups.
 *
 * A package's tests, type-check and lint load the source of every workspace
 * package it imports, and of every package those import. A confined run is
 * shown only what its target declares, and a file another package owns is
 * declared through a file group of that package, so the package lists these
 * groups among its targets and hands them to
 * {@link BuildAndCheckTypeScriptPackage} as `reads`. Their files are then in
 * the key of each run that reads them: an edit to a reached package's source
 * reruns those runs, and an edit to any other package does not.
 *
 * Each group also holds the files the reached package's `exports` names
 * outside those defaults: a consumer that imports `@smthrs/rpc/fixtures/Home`
 * loads `test/fixtures/Home.ts`, and one that imports `@smthrs/jj/wasm` loads
 * the committed `wasm/flows_jj.wasm`, which no `src/**` pattern covers. An
 * export under `dist/` is a build output, which the build that produces it
 * declares, so it is left out.
 *
 * The reach is read from the manifests when the declaration is evaluated,
 * which every command does: the package's `dependencies`,
 * `devDependencies`, `optionalDependencies` and `peerDependencies`, then the
 * `dependencies`, `optionalDependencies` and `peerDependencies` of each
 * package reached. pnpm installs and links an optional dependency like any
 * other, so a source that imports one reads it. Membership is
 * `pnpm-workspace.yaml`'s, through `scripts/workspace-packages.mjs`.
 *
 * A file group that names a directory holding no file is refused where every
 * declared input is resolved (`smthrs target //:targetIndex --write`, which a
 * release cut runs: `declared_input_missing`). So a `<directory>/**` pattern
 * is kept only for a package that has that directory; most have no `bin/`.
 *
 * @since 0.1.0
 */

import { Filegroup } from "@smthrs/targets/Filegroup"
import * as Input from "@smthrs/targets/Input"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { repoRoot, type WorkspacePackage, workspacePackages } from "../scripts/workspace-packages.mjs"

interface Candidate {
  readonly source: Input.File | Input.Glob
  readonly paths: ReadonlyArray<string>
}

interface Member extends WorkspacePackage {
  readonly sourceKey: string
  readonly version: string | undefined
  readonly candidates: Map<string, ReadonlyArray<Candidate>>
  reached?: ReadonlyArray<Member>
}

interface Workspace {
  readonly version: string | undefined
  readonly byName: ReadonlyMap<string, Member>
  readonly byDir: ReadonlyMap<string, Member>
}

const cachedWorkspaces = new Map<string, Workspace>()

const versionOf = (path: string): string | undefined => {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat && `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
}

const runtimeFields = ["dependencies", "optionalDependencies", "peerDependencies"]

const reach = ({ byName, byDir }: Workspace, cwd: string, imports: ReadonlyArray<string> = []) => {
  const own = byDir.get(cwd)
  if (own === undefined) return undefined
  if (own.reached !== undefined && imports.length === 0) return { own, members: own.reached }
  const reached = new Map<string, Member>()
  const add = (names: ReadonlyArray<string>): void => {
    for (const name of names) {
      const member = byName.get(name)
      if (member === undefined || member === own || reached.has(member.dir)) continue
      reached.set(member.dir, member)
      visit(member.manifest, runtimeFields)
    }
  }
  const visit = (manifest: Member["manifest"], fields: ReadonlyArray<string>): void => {
    for (const field of fields) {
      add(Object.keys((manifest as Record<string, Record<string, string> | undefined>)[field] ?? {}))
    }
  }
  visit(own.manifest, ["devDependencies", ...runtimeFields])
  add(imports)
  const members = [...reached.values()].sort((left, right) => left.dir < right.dir ? -1 : 1)
  if (imports.length === 0) own.reached = members
  return { own, members }
}

const current = (member: Member): boolean => member.version === versionOf(member.manifestPath)

// Allocate in workspace directory order so every caller sees the same keys.
// Reserve all original names before assigning suffixes to colliding paths.
const sourceKeys = (packages: ReadonlyArray<WorkspacePackage>) => {
  const bases = packages.map(({ dir }) => `sources-${dir.replaceAll("/", "-")}`)
  const nextSuffix = new Map(bases.map((base) => [base, 1]))
  return bases.map((base) => {
    let suffix = nextSuffix.get(base)!
    while (suffix > 1 && nextSuffix.has(`${base}-${suffix}`)) suffix++
    nextSuffix.set(base, suffix + 1)
    return suffix === 1 ? base : `${base}-${suffix}`
  })
}

// Reuse the sorted reach while the manifests that supplied its edges are
// unchanged. A cache hit only checks the caller and its reached packages.
const reachedMembers = (root: string, cwd: string, imports: ReadonlyArray<string> = []) => {
  const version = versionOf(join(root, "pnpm-workspace.yaml"))
  const hit = cachedWorkspaces.get(root)
  if (hit !== undefined && hit.version === version) {
    const previous = reach(hit, cwd, imports)
    if (previous === undefined) return undefined
    if (current(previous.own) && previous.members.every(current)) return previous.members
  }
  const packages = workspacePackages(root)
  const keys = sourceKeys(packages)
  const members = packages.map((member, index): Member => ({
    ...member,
    sourceKey: keys[index]!,
    version: versionOf(member.manifestPath),
    candidates: new Map()
  }))
  const workspace: Workspace = {
    version,
    byName: new Map(members.map((member) => [member.name, member])),
    byDir: new Map(members.map((member) => [member.dir, member]))
  }
  cachedWorkspaces.set(root, workspace)
  return reach(workspace, cwd, imports)?.members
}

/**
 * The package-relative files a manifest's `exports` names, beside what the
 * default `files` cover (`src/`, `bin/`, the manifest) and build outputs
 * (`dist/`). A `*` in a target stays a glob.
 */
const exportedFiles = (manifest: Member["manifest"]): ReadonlyArray<string> => {
  const targets = new Set<string>()
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.startsWith("./")) targets.add(value.slice(2))
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item)
    } else if (typeof value === "object" && value !== null) {
      for (const item of Object.values(value)) walk(item)
    }
  }
  walk((manifest as { readonly exports?: unknown }).exports)
  return [...targets].filter((file) => !/^(?:src|bin|dist)\//.test(file) && file !== "package.json").sort()
}

// Cache the input declarations and paths to probe, never a file's presence.
const candidatesFor = (root: string, member: Member, files: ReadonlyArray<string>): ReadonlyArray<Candidate> => {
  const base = join(root, member.dir)
  const candidate = (file: string, paths: ReadonlyArray<string>): Candidate => ({
    source: /[*?{[]/.test(file) ? Input.glob(file) : Input.file(file),
    paths
  })
  const defaults = files.map((file) => {
    const directory = /^([^*?{[]+)\/\*\*$/.exec(file)?.[1]
    if (directory !== undefined) return candidate(file, [join(base, directory)])
    const alternatives = /^\{([^}]+)\}([^*?{[]*)$/.exec(file)
    if (alternatives === null) return candidate(file, [])
    return candidate(file, alternatives[1]!.split(",").map((part) => join(base, `${part}${alternatives[2]!}`)))
  })
  const exported = exportedFiles(member.manifest).map((file) =>
    candidate(file, [join(base, file.includes("*") ? file.slice(0, file.lastIndexOf("/") + 1) : file)])
  )
  return [...defaults, ...exported]
}

/**
 * Options accepted by {@link WorkspaceSources}.
 *
 * @category models
 * @since 0.1.0
 */
export interface Options {
  /** The workspace-relative directory of the package whose reach is read. */
  readonly cwd: string
  /**
   * The files of each reached package a run reads, relative to that package:
   * its sources, the launchers its command line starts from, its manifest,
   * and its compiler configuration, which the test runner's compiler reads for
   * each source it loads from that package.
   *
   * @default ["src/**", "bin/**", "package.json", "{tsconfig,jsconfig,vibe.config}.json"]
   */
  readonly files?: ReadonlyArray<string> | undefined
  /** The workspace root. Omitted, the repository this module is in. */
  readonly root?: string | undefined
}

/**
 * One file group per workspace package reached from the package at `cwd`,
 * keyed by `sources-` and the package's directory with `/` as `-`. When
 * directories share a key, later ones in directory order get the next free
 * suffix (`-2`, `-3`, ...). The package itself is not among them.
 *
 * @category macros
 * @since 0.1.0
 */
export const WorkspaceSources = (options: Options): Readonly<Record<string, ReturnType<typeof Filegroup>>> => {
  const sources = reachedSources(options)
  if (sources === undefined) throw new TypeError(`WorkspaceSources: ${options.cwd} is not a workspace package`)
  return sources
}

/**
 * {@link WorkspaceSources}, or `undefined` when `cwd` is not a workspace
 * package, from one reading of the workspace's manifests.
 *
 * @category macros
 * @since 0.1.0
 */
export const reachedSources = (
  options: Options
): Readonly<Record<string, ReturnType<typeof Filegroup>>> | undefined => {
  const root = options.root ?? repoRoot
  const reached = reachedMembers(root, options.cwd)
  return reached === undefined ? undefined : groupsOf(root, reached, options.files)
}

const groupsOf = (
  root: string,
  members: ReadonlyArray<Member>,
  given: ReadonlyArray<string> | undefined
): Readonly<Record<string, ReturnType<typeof Filegroup>>> => {
  const files = given ?? ["src/**", "bin/**", "package.json", "{tsconfig,jsconfig,vibe.config}.json"]
  const filesKey = files.join("\0")
  const srcsFor = (member: Member) => {
    let candidates = member.candidates.get(filesKey)
    if (candidates === undefined) {
      candidates = candidatesFor(root, member, files)
      member.candidates.set(filesKey, candidates)
    }
    return candidates.filter(({ paths }) => paths.length === 0 || paths.some(existsSync)).map(({ source }) => source)
  }
  return Object.fromEntries(
    members.map((member) => [member.sourceKey, Filegroup({ srcs: srcsFor(member), cwd: member.dir })])
  )
}

/**
 * Options accepted by {@link TestSources}.
 *
 * @category models
 * @since 0.1.0
 */
export interface TestSourcesOptions extends Options {
  /** The workspace packages the tests import and the package's manifest does not reach, such as `@smthrs/agent`. */
  readonly imports: ReadonlyArray<string>
}

/**
 * The file groups only a package's tests read, for `testDeps`.
 *
 * The repository root links every workspace package, so a test can import one
 * that its own package does not depend on. {@link WorkspaceSources} reads the
 * manifest and misses it, and the confined run of the suite cannot load it.
 * These are the groups of each imported package and of what it reaches,
 * without those {@link WorkspaceSources} already gives. The library and the
 * type check keep their own inputs, so an edit to a package only the tests
 * import does not rebuild the library.
 *
 * @category macros
 * @since 0.1.0
 */
export const TestSources = (options: TestSourcesOptions): Readonly<Record<string, ReturnType<typeof Filegroup>>> => {
  const root = options.root ?? repoRoot
  const own = new Set(reachedMembers(root, options.cwd)?.map(({ dir }) => dir))
  const all = reachedMembers(root, options.cwd, options.imports)
  if (all === undefined) throw new TypeError(`TestSources: ${options.cwd} is not a workspace package`)
  for (const name of options.imports) {
    const member = all.find((candidate) => candidate.name === name)
    if (member === undefined) throw new TypeError(`TestSources: ${name} is not another workspace package`)
    if (own.has(member.dir)) throw new TypeError(`TestSources: the manifest of ${options.cwd} already reaches ${name}`)
  }
  return groupsOf(root, all.filter(({ dir }) => !own.has(dir)), options.files)
}
