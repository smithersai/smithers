/**
 * Advisory dependency distances for Bun test selection on repository snapshots.
 *
 * @since 1.0.0
 */

import {
  analyzeModuleSyntax,
  isAnalyzableCodeFile,
  type ModuleDependencySyntax,
  resolveImportSpecifier
} from "@smthrs/targets/Analysis"
import { parse } from "jsonc-parser"

/**
 * Pass the same map to reuse parsed imports and resolved edges across snapshots.
 * Recheck changed resolution inputs, including paths that previously did not exist.
 *
 * @category models
 * @since 1.0.0
 */
export type BunGraphCache = Map<string, { readonly source: string; readonly imports: ReadonlyArray<string> }>

type CacheEntry = { readonly source: string; readonly imports: ReadonlyArray<string> }
const cachedRefs = new WeakMap<CacheEntry, ReadonlyArray<string>>()

// A failed extension or index probe matters as much as the winning path:
// creating foo.ts can shadow a previously resolved foo/index.ts.
class TrackedPaths extends Set<string> {
  probes = new Map<string, boolean>()
  includes(path: string): boolean {
    return super.has(path)
  }
  override has(path: string): boolean {
    const hit = super.has(path)
    this.probes.set(path, hit)
    return hit
  }
}

interface ResolvedNode {
  readonly parsed: CacheEntry
  readonly probes: ReadonlyMap<string, boolean>
  readonly targets: ReadonlyArray<string>
}

interface GraphState {
  readonly recent: Map<string, CacheEntry>
  readonly config: ReadonlyArray<readonly [string, string]>
  readonly resolver: ReturnType<typeof resolver>
  readonly paths: TrackedPaths
  readonly jest: boolean
  readonly nodes: ReadonlyMap<string, ResolvedNode>
  readonly tests: ReadonlyArray<string>
  readonly affected: (changed: ReadonlyArray<string>) => ReadonlyMap<string, number>
}

const graphStates = new WeakMap<BunGraphCache, GraphState>()

const stillResolves = (node: ResolvedNode, files: ReadonlyMap<string, string>) => {
  for (const [path, hit] of node.probes) {
    if (hit !== files.has(path)) return false
  }
  return true
}

type Fields = Readonly<Record<string, unknown>>
const fields = (value: unknown): Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}

const normalizeRel = (from: string, rel: string): string | undefined => {
  const parts = from.includes("/") ? from.slice(0, from.lastIndexOf("/")).split("/") : []
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue
    if (seg !== "..") parts.push(seg)
    else if (parts.pop() === undefined) return undefined
  }
  return parts.length ? parts.join("/") : undefined
}

const nearest = <A>(configs: ReadonlyMap<string, A>, file: string, name: string): A | undefined => {
  let dir = file.slice(0, file.lastIndexOf("/") + 1)
  while (dir.length > 1) {
    const found = configs.get(dir + name)
    if (found !== undefined) return found
    dir = dir.slice(0, dir.lastIndexOf("/", dir.length - 2) + 1)
  }
  return configs.get(name)
}

// Exact aliases beat wildcard aliases. Among wildcard matches prefer the
// longest prefix, then the longest suffix. Null exports block broader matches.
const targets = (mapping: Fields, key: string): ReadonlyArray<string> => {
  let entry = mapping[key]
  let capture = ""
  if (!Object.hasOwn(mapping, key)) {
    let best = -1
    let length = 0
    for (const pattern of Object.keys(mapping)) {
      const star = pattern.indexOf("*")
      if (star < best || (star === best && pattern.length <= length) || star === -1) continue
      const suffix = pattern.slice(star + 1)
      if (!key.startsWith(pattern.slice(0, star)) || !key.endsWith(suffix)) continue
      capture = key.slice(star, key.length - suffix.length)
      best = star
      length = pattern.length
      entry = mapping[pattern]
    }
  }
  while (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
    const conditions = fields(entry)
    entry = conditions.bun ?? conditions.import ?? conditions.node ?? conditions.default ?? conditions.require
  }
  return (Array.isArray(entry) ? entry : [entry])
    .filter((path): path is string => typeof path === "string")
    .map((path) => path.replaceAll("*", () => capture))
}

// Only literal preload paths from the top level and [test] section are
// meaningful here. Never load a repository's config or execute its setup.
const preloads = (text: string): Array<string> => {
  const paths: Array<string> = []
  let section = ""
  const declarations = /^\s*(?:\[([^\]\n]+)\]|preload\s*=\s*(\[[^\]]*\]|"[^"\n]*"|'[^'\n]*'))/gm
  for (const [, header, value] of text.matchAll(declarations)) {
    if (header !== undefined) section = header
    else if (section === "" || section === "test") {
      for (const match of value!.matchAll(/["']([^"'\n]+)["']/g)) paths.push(match[1]!)
    }
  }
  return paths
}

const resolver = (entries: ReadonlyArray<readonly [string, string]>) => {
  const configs = new Map<string, { file: string; options: Fields }>()
  const packages = new Map<string, { file: string; exports: Fields }>()
  const setup = new Map<string, { file: string; paths: ReadonlyArray<string> }>()
  for (const [file, text] of entries) {
    if (/(?:^|\/)bunfig\.toml$/.test(file)) setup.set(file, { file, paths: preloads(text) })
    if (!/(?:^|\/)(?:package|tsconfig)\.json$/.test(file)) continue
    const data = fields(parse(text, [], { allowTrailingComma: true }))
    if (file.endsWith("tsconfig.json")) {
      const opts = fields(data.compilerOptions)
      configs.set(file, { file, options: { baseUrl: opts.baseUrl, paths: opts.paths } })
    } else {
      configs.set(file, { file, options: fields(data.imports) })
      if (typeof data.name !== "string" || /(?:^|\/)(?:node_modules|fixtures|__fixtures__|test)\//.test(file)) continue
      const entries = fields(data.exports)
      const exports = Object.keys(entries).some((path) => path.startsWith("."))
        ? entries
        : { ".": data.exports ?? data.module ?? data.main ?? ["src/index", "index"], "./*": ["src/*", "*"] }
      packages.set(data.name, { file, exports })
    }
  }

  // Use the build analyzer's path normalization, extension and index probes.
  const empty = new Map<string, never>()
  const probe = (file: string, candidates: ReadonlyArray<string>, paths: ReadonlySet<string>, base = ".") => {
    for (const candidate of candidates) {
      const resolved = resolveImportSpecifier(file, "./" + base + "/" + candidate, paths, empty)
      if (resolved !== undefined) return resolved
    }
    return undefined
  }
  const resolve = (file: string, specifier: string, paths: ReadonlySet<string>): string | undefined => {
    if (specifier.startsWith(".")) return resolveImportSpecifier(file, specifier.split(/[?#]/, 1)[0]!, paths, empty)
    if (specifier.startsWith("#")) {
      const pkg = nearest(configs, file, "package.json")
      if (pkg) {
        const candidates = targets(pkg.options, specifier)
        if (candidates.length) return probe(pkg.file, candidates, paths)
      }
    }
    const config = nearest(configs, file, "tsconfig.json")
    if (config) {
      const { baseUrl, paths: tsPaths } = config.options
      const candidates = targets(fields(tsPaths), specifier)
      const target = typeof baseUrl === "string"
        ? probe(config.file, [...candidates, specifier], paths, baseUrl)
        : probe(config.file, candidates, paths)
      if (target !== undefined) return target
    }
    const slash = specifier.indexOf("/", specifier.startsWith("@") ? specifier.indexOf("/") + 1 : 0)
    const pkg = packages.get(slash < 0 ? specifier : specifier.slice(0, slash))
    if (pkg) return probe(pkg.file, targets(pkg.exports, slash < 0 ? "." : "." + specifier.slice(slash)), paths)
    return undefined
  }

  // A source snapshot may omit data files entirely. Keep the exact path for
  // the diff even then. Never apply working-directory lookup to bare imports.
  const resolveRef = (file: string, ref: string, paths: ReadonlySet<string>, jest: boolean) => {
    if (ref.startsWith("./") || ref.startsWith("../")) {
      // Retain the existing module lookup for extensionless paths and
      // directories. Never map a parent outside the repository to its index.
      const target = normalizeRel(file, ref)
      return target === undefined ? undefined : resolve(file, ref, paths) ?? target
    }
    const pkg = jest ? undefined : nearest(configs, file, "package.json")
    const dir = pkg ? pkg.file.slice(0, pkg.file.lastIndexOf("/") + 1) : ""
    return dir + ref
  }
  // Ignore edits to unrelated manifest fields such as a version bump.
  const key = JSON.stringify([[...configs], [...packages], [...setup]])
  return { resolve, resolveRef, setup, key }
}

const parseLists = (syntax: ModuleDependencySyntax) => {
  const imports: Array<string> = []
  const refs: Array<string> = []
  for (const edge of syntax.imports) {
    if (edge.dynamic || edge.typeOnly) continue
    if (edge.form === "reference") refs.push(edge.specifier)
    else imports.push(edge.specifier)
  }
  return { imports, refs }
}

// Keep earlier query functions independent without retaining a chain of snapshots.
const query =
  (discovered: ReadonlySet<string>, reverse: ReadonlyMap<string, ReadonlyArray<string>>) =>
  (changed: ReadonlyArray<string>): ReadonlyMap<string, number> => {
    const found = new Map<string, number>()
    const distance = new Map(changed.map((file) => [file, 0]))
    for (const [file, depth] of distance) {
      if (discovered.has(file)) found.set(file, depth)
      for (const parent of reverse.get(file) ?? []) {
        if (!distance.has(parent)) distance.set(parent, depth + 1)
      }
    }
    return found
  }

/**
 * Index modules reachable from Bun files or an explicit Jest suite list. Each query walks the
 * reverse edges breadth first from all changed paths, so self is at distance
 * zero and each reachable test is reported at its shortest distance. Computed
 * imports and external packages add no edges. Never use this for cache keys.
 *
 * For repeated in-process queries use the optional path cache. For persistent
 * reuse, pass a dedicated map of source-free syntax and the host's content
 * fingerprint function. Only entries reachable in this snapshot are retained.
 *
 * @category impact
 * @since 1.0.0
 * @throws {never}
 */
export const bunGraph = (
  files: ReadonlyMap<string, string>,
  cache?: BunGraphCache,
  persisted?: {
    readonly syntaxByFingerprint: Map<string, ModuleDependencySyntax>
    readonly contentFingerprint: (source: string) => string
  },
  suites?: ReadonlyArray<string>
): {
  readonly syntaxHits: number
  readonly syntaxMisses: number
  readonly tests: ReadonlyArray<string>
  readonly affected: (changed: ReadonlyArray<string>) => ReadonlyMap<string, number>
} => {
  const prior = cache?.size && !persisted ? graphStates.get(cache) : undefined
  // Compare the snapshot itself. Callers can mutate the map in place, and the
  // change being scored may span a different pair of revisions.
  const config: Array<readonly [string, string]> = []
  const discovered = new Set(suites)
  let samePaths = prior?.paths.size === files.size
  for (const file of files.keys()) {
    if (samePaths && !prior!.paths.includes(file)) samePaths = false
    if (/(?:^|\/)(?:bunfig\.toml|(?:package|tsconfig)\.json)$/.test(file)) config.push([file, files.get(file)!])
    if (!suites && /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) && !/(?:^|\/)node_modules\//.test(file)) {
      discovered.add(file)
    }
  }
  const tests = [...discovered].sort()
  const sameConfig = prior && config.length === prior.config.length &&
    config.every(([file, text], i) => file === prior.config[i]![0] && text === prior.config[i]![1])
  const res = sameConfig ? prior.resolver : resolver(config)
  const previous = prior?.resolver.key === res.key && prior.jest === Boolean(suites) ? prior.nodes : undefined
  // The returned query closes over its own reverse edges, never a mutable graph.
  if (
    prior && previous && samePaths && tests.length === prior.tests.length &&
    tests.every((test, i) => test === prior.tests[i])
  ) {
    let identical = true
    for (const [file, node] of previous) {
      if (cache!.get(file) !== node.parsed || files.get(file) !== node.parsed.source) {
        identical = false
        break
      }
    }
    if (identical) return { tests, affected: prior.affected, syntaxHits: previous.size, syntaxMisses: 0 }
  }
  const paths = samePaths ? prior!.paths : new TrackedPaths(files.keys())
  paths.probes = new Map()
  const nodes = new Map<string, ResolvedNode>()
  const reverse = new Map<string, Array<string>>()
  const queue = new Set(tests)
  const link = (importer: string, target: string) => {
    const parents = reverse.get(target)
    if (parents) parents.push(importer)
    else reverse.set(target, [importer])
    if (isAnalyzableCodeFile(target) && files.has(target)) queue.add(target)
  }
  // A branch switch or revert often restores a recently replaced version.
  // Bound both the number and size of the extra in-memory syntax entries.
  const recent = prior?.recent ?? new Map<string, CacheEntry>()
  const setupCache = new Map<string, ReadonlyArray<string>>()
  for (const test of tests) {
    if (suites) break
    const setup = nearest(res.setup, test, "bunfig.toml")
    if (!setup) continue
    let targets = setupCache.get(setup.file)
    if (!targets) {
      targets = [
        setup.file,
        ...setup.paths.map((p) => res.resolve(setup.file, p, paths)).filter((p) => p !== undefined)
      ]
      setupCache.set(setup.file, targets)
    }
    for (const target of targets) link(test, target)
  }
  let syntaxMisses = 0
  const active = new Set<string>()
  const syntaxOf = (source: string): ModuleDependencySyntax => {
    const key = persisted?.contentFingerprint(source)
    if (key !== undefined) {
      active.add(key)
      const hit = persisted!.syntaxByFingerprint.get(key)
      if (hit) return hit
    }
    syntaxMisses++
    // The full module summary also contains source text. Persist only syntax.
    const { imports, hasOpenImport } = analyzeModuleSyntax(source)
    const syntax = { imports, hasOpenImport }
    if (key !== undefined) persisted!.syntaxByFingerprint.set(key, syntax)
    return syntax
  }

  // A growing Set visits each module once, including across import cycles.
  for (const file of queue) {
    const source = files.get(file)!
    let parsed = cache?.get(file)
    if (persisted || parsed?.source !== source) {
      if (parsed && !persisted && parsed.source.length <= 64 * 1024 && cachedRefs.has(parsed)) {
        if (recent.size >= 128) recent.delete(recent.keys().next().value!)
        recent.set(parsed.source, parsed)
      }
      parsed = recent.get(source)
      if (!parsed) {
        const lists = parseLists(syntaxOf(source))
        parsed = { source, imports: lists.imports }
        cachedRefs.set(parsed, lists.refs)
      }
      cache?.set(file, parsed)
    }
    let node = previous?.get(file)
    if (node?.parsed !== parsed || (!samePaths && !stillResolves(node, files))) {
      paths.probes = new Map()
      const targets: Array<string> = []
      for (const specifier of parsed.imports) {
        const target = res.resolve(file, specifier, paths)
        if (target !== undefined) targets.push(target)
      }
      for (const ref of cachedRefs.get(parsed) ?? []) {
        const target = res.resolveRef(file, ref, paths, Boolean(suites))
        if (target !== undefined) targets.push(target)
      }
      node = { parsed, targets, probes: paths.probes }
    }
    nodes.set(file, node)
    for (const target of node.targets) link(file, target)
  }

  if (persisted) {
    for (const key of persisted.syntaxByFingerprint.keys()) {
      if (!active.has(key)) persisted.syntaxByFingerprint.delete(key)
    }
  }

  const affected = query(discovered, reverse)
  if (cache && !persisted) {
    graphStates.set(cache, { recent, config, resolver: res, paths, jest: Boolean(suites), nodes, tests, affected })
  }
  return { tests, affected, syntaxHits: queue.size - syntaxMisses, syntaxMisses }
}
