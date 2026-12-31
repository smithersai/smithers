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
 * Reuse the last parsed imports per path between revisions. Resolution always
 * uses the current snapshot, even when an importer's text has not changed.
 *
 * @category models
 * @since 1.0.0
 */
export type BunGraphCache = Map<string, { readonly source: string; readonly imports: ReadonlyArray<string> }>

type Fields = Readonly<Record<string, unknown>>
const fields = (value: unknown): Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}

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

const resolver = (files: ReadonlyMap<string, string>) => {
  const paths = new Set(files.keys())
  const configs = new Map<string, { file: string; options: Fields }>()
  const packages = new Map<string, { file: string; exports: Fields }>()
  const setup = new Map<string, { file: string; paths: ReadonlyArray<string> }>()
  for (const [file, text] of files) {
    if (/(?:^|\/)bunfig\.toml$/.test(file)) setup.set(file, { file, paths: preloads(text) })
    if (!/(?:^|\/)(?:package|tsconfig)\.json$/.test(file)) continue
    const data = fields(parse(text, [], { allowTrailingComma: true }))
    if (file.endsWith("tsconfig.json")) {
      configs.set(file, { file, options: fields(data.compilerOptions) })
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
  const probe = (file: string, candidates: ReadonlyArray<string>, base = ".") => {
    for (const candidate of candidates) {
      const resolved = resolveImportSpecifier(file, "./" + base + "/" + candidate, paths, empty)
      if (resolved !== undefined) return resolved
    }
    return undefined
  }
  const resolve = (file: string, specifier: string): string | undefined => {
    if (specifier.startsWith(".")) return resolveImportSpecifier(file, specifier.split(/[?#]/, 1)[0]!, paths, empty)
    if (specifier.startsWith("#")) {
      const pkg = nearest(configs, file, "package.json")
      if (pkg) {
        const candidates = targets(pkg.options, specifier)
        if (candidates.length) return probe(pkg.file, candidates)
      }
    }
    const config = nearest(configs, file, "tsconfig.json")
    if (config) {
      const { baseUrl, paths } = config.options
      const candidates = targets(fields(paths), specifier)
      const target = typeof baseUrl === "string"
        ? probe(config.file, [...candidates, specifier], baseUrl)
        : probe(config.file, candidates)
      if (target !== undefined) return target
    }
    const slash = specifier.indexOf("/", specifier.startsWith("@") ? specifier.indexOf("/") + 1 : 0)
    const pkg = packages.get(slash < 0 ? specifier : specifier.slice(0, slash))
    if (pkg) return probe(pkg.file, targets(pkg.exports, slash < 0 ? "." : "." + specifier.slice(slash)))
    return undefined
  }
  return { resolve, setup }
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
  const tests = suites ?
    [...new Set(suites)].sort() :
    [...files.keys()].filter((file) =>
      /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) && !/(?:^|\/)node_modules\//.test(file)
    ).sort()
  const { resolve, setup } = resolver(files)
  const reverse = new Map<string, Set<string>>()
  const queue = new Set(tests)
  const link = (importer: string, target: string | undefined) => {
    if (target === undefined) return
    const parents = reverse.get(target) ?? new Set<string>()
    parents.add(importer)
    reverse.set(target, parents)
    if (isAnalyzableCodeFile(target)) queue.add(target)
  }
  for (const test of tests) {
    if (suites) continue
    const config = nearest(setup, test, "bunfig.toml")
    if (!config) continue
    link(test, config.file)
    for (const path of config.paths) link(test, resolve(config.file, path))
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
      const imports = syntaxOf(source).imports
        .filter((edge) => !edge.dynamic && !edge.typeOnly)
        .map((edge) => edge.specifier)
      parsed = { source, imports }
      cache?.set(file, parsed)
    }
    for (const specifier of parsed.imports) link(file, resolve(file, specifier))
  }

  if (persisted) {
    for (const key of persisted.syntaxByFingerprint.keys()) {
      if (!active.has(key)) persisted.syntaxByFingerprint.delete(key)
    }
  }

  const testSet = new Set(tests)
  const affected = (changed: ReadonlyArray<string>): ReadonlyMap<string, number> => {
    const found = new Map<string, number>()
    const distance = new Map(changed.map((file) => [file, 0]))
    for (const [file, depth] of distance) {
      if (testSet.has(file)) found.set(file, depth)
      for (const parent of reverse.get(file) ?? []) {
        if (!distance.has(parent)) distance.set(parent, depth + 1)
      }
    }
    return found
  }
  return { tests, affected, syntaxHits: queue.size - syntaxMisses, syntaxMisses }
}
