/**
 * The rules an `ImportRules` declaration holds a package to, and the check that
 * runs them.
 *
 * `ImportRules` (the macro) declares the target; this module is what the
 * target runs, through `scripts/import-rules.mjs`, in the declaring package's
 * directory. It reads every source the rules cover once with
 * {@link ImportAnalysis.analyze} and reports each violation with its file and
 * line and the rule's `because`.
 *
 * Node loads this module directly through type stripping, so it uses only
 * erasable TypeScript and imports nothing but Node built-ins and, through the
 * analysis, `typescript` and `vibelang/eslint`.
 *
 * @since 0.1.0
 */

import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { isBuiltin } from "node:module"
import { join, matchesGlob, posix } from "node:path"
import * as ImportAnalysis from "./ImportAnalysis.ts"

/**
 * What every rule kind declares.
 *
 * @category models
 * @since 0.1.0
 */
export interface RuleScope {
  /**
   * Package-relative globs of the sources the rule reads, matched with
   * `node:path` `matchesGlob`: `*` stops at `/` and `**` crosses it, so
   * `src/**\/*.tsx` is every `.tsx` file under `src/`.
   * A rule must match at least one source; an empty scope throws with the
   * rule's index, kind, patterns and reason before any source is analyzed.
   *
   * @default every source file in the package
   */
  readonly files?: ReadonlyArray<string> | undefined
  /**
   * Package-relative paths, not globs, of sources that break the rule today
   * and that it lets through. A listed source that no longer breaks the rule,
   * or that the rule does not read, is a violation of its own, so the list
   * only shrinks.
   *
   * @default none
   */
  readonly except?: ReadonlyArray<string> | undefined
  /**
   * Why the rule holds, naming the `AGENTS.md` rule that governs it. Every
   * violation prints it.
   */
  readonly because: string
}

/**
 * Whether a type-only reference escapes a rule. Only the import rule kinds
 * take it; a call is never type-only.
 *
 * @category models
 * @since 0.1.0
 */
export interface TypeOnlyOption {
  /**
   * Allow a reference that loads nothing at runtime: `import type`,
   * `export type`, a `type` modifier on a named element, or an `import()`
   * type. A declaration whose elements all carry `type` modifiers still
   * counts as a module import.
   *
   * @default false
   */
  readonly allowTypeOnly?: boolean | undefined
}

/**
 * Forbids importing modules.
 *
 * @category models
 * @since 0.1.0
 */
export interface ForbidRule extends RuleScope, TypeOnlyOption {
  readonly kind: "forbid"
  /**
   * Module specifier globs: `effect` is the root, `effect/*` one level below it, `effect/**` every subpath.
   */
  readonly modules: ReadonlyArray<string>
  /** Also match relative references against their normalized source-relative path, rooted at `/`. Default `false`. */
  readonly normalizeRelative?: boolean | undefined
}

/**
 * Forbids taking names from modules: a named import, a re-export, a default
 * import (`default`), a member read through a namespace or default binding
 * (`React.useState`, `React["useState"]`, `const { useState } = React`), or a
 * dynamic `import()` or `require()`. A use that takes the module's exports
 * without naming them (`export *`, a binding passed on or indexed by a
 * variable) fails too, because the rule cannot see which names it takes.
 *
 * @category models
 * @since 0.1.0
 */
export interface ForbidNamesRule extends RuleScope, TypeOnlyOption {
  readonly kind: "forbidNames"
  /** Module specifier globs the names come from. */
  readonly modules: ReadonlyArray<string>
  /** Also match relative references against their normalized source-relative path, rooted at `/`. Default `false`. */
  readonly normalizeRelative?: boolean | undefined
  /** Exported names, matched exactly. */
  readonly names: ReadonlyArray<string>
}

/**
 * Forbids a deep import of a package: a specifier that names a subpath of a
 * package whose name matches.
 *
 * @category models
 * @since 0.1.0
 */
export interface RootImportsOnlyRule extends RuleScope, TypeOnlyOption {
  readonly kind: "rootImportsOnly"
  /** Package-name globs, such as `@smthrs/*` or `effect`. */
  readonly packages: ReadonlyArray<string>
}

/**
 * Forbids calls by the callee's text, such as `Model.stream`, or by the
 * callee's final member name, such as `*.route`.
 *
 * By default the match sees calls only. `Model.stream` sees `Model.stream(request)` and not
 * `const model = yield* Model.Model; model.stream(request)`, nor a callee
 * reached through destructuring, an alias or a parameter. `*.route` sees every
 * call of a `route` member whatever its receiver, including one reached
 * through a variable, an alias or a parameter; only destructuring escapes it.
 *
 * @category models
 * @since 0.1.0
 */
export interface ForbidCallsRule extends RuleScope {
  readonly kind: "forbidCalls"
  /**
   * Also forbid taking a matching function as a value: identifiers, member
   * reads, statically named destructured properties and named imports (matched as `<module>.<export>`).
   * This catches callbacks and aliases at the point the function is taken.
   *
   * @default false
   */
  readonly includeReferences?: boolean | undefined
  /**
   * Callees, each one of:
   *
   * - a callee's text, such as `Model.stream` or `page.context().route`,
   *   matched exactly against {@link ImportAnalysis.Call.callee}, so
   *   `page.route` does not match `tab.page.route`;
   * - `*.<member>`, such as `*.route`, matching every call whose callee ends
   *   in that member, whatever the receiver: `page.route(...)`,
   *   `tab.page.route(...)`, `page.context().route(...)`, `page?.route(...)`
   *   and `page["route"](...)`, but not `router.routes()`, `reroute()` or a
   *   bare `route()`.
   *
   * Either form may end in the leading arguments the call must have, in
   * parentheses: a name such as `Date`, or a string in double quotes.
   * `*.spyOn(Date)` matches `vi.spyOn(Date, "now")` and not
   * `vi.spyOn(console, "warn")`, and `spyOn(globalThis, "setTimeout")` matches
   * only that timer. A name is matched as written, so an alias escapes it.
   *
   * A `*` anywhere else is refused.
   */
  readonly callees: ReadonlyArray<string>
}

/**
 * Forbids Node builtins (including bare names) and Node/Bun module schemes.
 *
 * @category models
 * @since 0.1.0
 */
export interface ForbidHostModulesRule extends RuleScope, TypeOnlyOption {
  readonly kind: "forbidHostModules"
}

/**
 * One rule of an `ImportRules` declaration.
 *
 * @category models
 * @since 0.1.0
 */
export type ImportRule = ForbidHostModulesRule | ForbidRule | ForbidNamesRule | RootImportsOnlyRule | ForbidCallsRule

/**
 * One source that breaks one rule.
 *
 * @category models
 * @since 0.1.0
 */
export interface Violation {
  /** The package-relative path of the source. */
  readonly file: string
  readonly line: number
  /** The rule's index in the declaration. */
  readonly rule: number
  readonly kind: ImportRule["kind"]
  /** What the source does, such as `imports "effect"`. */
  readonly usage: string
  readonly because: string
}

/**
 * One source to check: its package-relative path and its text.
 *
 * @category models
 * @since 0.1.0
 */
export interface Source {
  readonly path: string
  readonly text: string
}

/**
 * The file extensions a source has: TypeScript's and JavaScript's, and
 * VibeLang's `.vibe`, whose import syntax is TypeScript's.
 *
 * @category constants
 * @since 0.1.0
 */
export const sourceExtensions: ReadonlyArray<string> = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".vibe",
  ".vibex"
]

/**
 * Directories never read: dependencies, build and test output, and every
 * dot-directory (tool state such as `.alchemy` or `.wrangler`).
 */
const skippedDirectories = new Set([
  "node_modules",
  "dist",
  "coverage",
  "target",
  "tmp",
  "test-results",
  "playwright-report"
])

const kinds = ["forbid", "forbidNames", "rootImportsOnly", "forbidCalls", "forbidHostModules"] as const

/** The keys each rule kind accepts, beyond `kind`, `because` and `files`. */
const kindKeys: Readonly<Record<ImportRule["kind"], ReadonlyArray<string>>> = {
  forbid: ["modules", "allowTypeOnly", "normalizeRelative"],
  forbidHostModules: ["allowTypeOnly"],
  forbidNames: ["modules", "names", "allowTypeOnly", "normalizeRelative"],
  rootImportsOnly: ["packages", "allowTypeOnly"],
  forbidCalls: ["callees", "includeReferences"]
}

/** The non-empty string list a rule names at `key`, or a reason it is not one. */
const stringList = (rule: Record<string, unknown>, key: string): ReadonlyArray<string> | string => {
  const value = rule[key]
  if (!Array.isArray(value) || value.length === 0) return `\`${key}\` must be a non-empty array of strings`
  if (!value.every((entry) => typeof entry === "string" && entry.trim() !== "")) {
    return `\`${key}\` must hold only non-empty strings`
  }
  return value as ReadonlyArray<string>
}

/** A `forbidCalls` entry that names a member whatever its receiver: `*.route`, `*.#send`. */
const memberPattern = /^\*\.#?[A-Za-z_$][\w$]*$/

/** An argument a `forbidCalls` entry may require: a dotted name, or a string in double quotes. */
const argumentPattern = /^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|"[^"(),]+")$/

interface CalleeEntry {
  readonly callee: string
  readonly arguments: ReadonlyArray<string>
}

/** A `forbidCalls` entry as the callee it names and the leading arguments it requires. */
const calleeEntry = (entry: string): CalleeEntry => {
  const open = entry.endsWith(")") && !entry.endsWith("()") ? entry.lastIndexOf("(") : -1
  return open === -1
    ? { callee: entry, arguments: [] }
    : { callee: entry.slice(0, open), arguments: entry.slice(open + 1, -1).split(",").map((argument) => argument.trim()) }
}

/** A package-relative glob, or a reason it is not one. */
const packageRelative = (glob: string): string | undefined =>
  glob.startsWith("/") || glob.split("/").includes("..") ? `files glob "${glob}" must be package-relative` : undefined

/**
 * Checks a declaration's rules and returns them, or throws a `TypeError`
 * naming the first rule that is not one and why.
 *
 * Unknown keys are refused, so a misspelled `module` for `modules` fails at
 * declaration instead of matching nothing.
 *
 * @category validation
 * @since 0.1.0
 */
export const validateRules = (rules: unknown): ReadonlyArray<ImportRule> => {
  if (!Array.isArray(rules) || rules.length === 0) throw new TypeError("ImportRules needs a non-empty array of rules")
  rules.forEach((candidate: unknown, index) => {
    const refuse = (reason: string): never => {
      throw new TypeError(`ImportRules rule ${index}: ${reason}`)
    }
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) refuse("must be an object")
    const rule = candidate as Record<string, unknown>
    const kind = rule["kind"]
    if (!kinds.includes(kind as ImportRule["kind"])) refuse(`\`kind\` must be one of ${kinds.join(", ")}`)
    const allowed = new Set(["kind", "because", "files", "except", ...kindKeys[kind as ImportRule["kind"]]])
    const unknown = Object.keys(rule).filter((key) => !allowed.has(key))
    if (unknown.length > 0) refuse(`${kind as string} does not take ${unknown.map((key) => `\`${key}\``).join(", ")}`)
    if (typeof rule["because"] !== "string" || rule["because"].trim() === "") {
      refuse("`because` must say why, naming the AGENTS.md rule that governs it")
    }
    if (rule["files"] !== undefined) {
      const files = stringList(rule, "files")
      if (typeof files === "string") refuse(files)
      for (const glob of files as ReadonlyArray<string>) {
        const reason = packageRelative(glob)
        if (reason !== undefined) refuse(reason)
      }
    }
    if (rule["except"] !== undefined) {
      const except = stringList(rule, "except")
      if (typeof except === "string") refuse(except)
      const pattern = (except as ReadonlyArray<string>).find((path) =>
        /[*?{[]/.test(path) || packageRelative(path) !== undefined
      )
      if (pattern !== undefined) refuse(`\`except\` entry "${pattern}" must be the package-relative path of one source`)
    }
    for (const key of kindKeys[kind as ImportRule["kind"]]) {
      if (key === "allowTypeOnly" || key === "includeReferences" || key === "normalizeRelative") {
        if (rule[key] !== undefined && typeof rule[key] !== "boolean") refuse("`" + key + "` must be a boolean")
        continue
      }
      const list = stringList(rule, key)
      if (typeof list === "string") refuse(list)
      if (key !== "callees") continue
      for (const entry of list as ReadonlyArray<string>) {
        const { arguments: required, callee } = calleeEntry(entry)
        if (callee === "" || (callee.includes("*") && !memberPattern.test(callee))) {
          refuse(`\`callees\` entry "${entry}" must be a callee or \`*.<member>\``)
        }
        if (!required.every((argument) => argumentPattern.test(argument))) {
          refuse(`\`callees\` entry "${entry}" may require only names and double-quoted strings as arguments`)
        }
      }
    }
  })
  return rules as ReadonlyArray<ImportRule>
}

/**
 * Lists a package's sources, package-relative with `/`, sorted.
 *
 * Every file with a {@link sourceExtensions} extension counts, except under
 * `node_modules`, build and test output, a dot-directory, or a nested
 * directory holding its own `package.json` (another package). Symbolic links
 * are not followed. Generated VibeLang declarations (`*.d.vibe.ts`) are excluded;
 * authored ambient declarations are still sources.
 *
 * @category files
 * @since 0.1.0
 */
export const listSources = (packageDirectory: string): ReadonlyArray<string> => {
  const found: Array<string> = []
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(packageDirectory, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || skippedDirectories.has(entry.name)) continue
        const nested = lstatSync(join(packageDirectory, path, "package.json"), { throwIfNoEntry: false })
        if (nested?.isFile() === true) continue
        walk(path)
      } else if (
        entry.isFile() && !/(?:\.d\.vibex?\.ts|\.vibex?\.text\.d\.ts)$/.test(entry.name) &&
        sourceExtensions.some((extension) => entry.name.endsWith(extension))
      ) {
        found.push(path)
      }
    }
  }
  walk("")
  return found.sort()
}

/**
 * The directories under `packageDirectory`, relative to it, whose sources
 * {@link listSources} reads and that declare a build package of their own with
 * a `PACKAGE.ts` and no `package.json`. A declared glob stops at each one.
 *
 * @category files
 * @since 0.1.0
 */
export const nestedDeclarations = (packageDirectory: string): ReadonlyArray<string> =>
  listSources(packageDirectory).filter((path) => path.endsWith("/PACKAGE.ts")).map((path) => posix.dirname(path))

/** The npm package a bare specifier names, or undefined for a relative, absolute or scheme specifier. */
const packageName = (specifier: string): string | undefined => {
  if (/^[./#~]/.test(specifier) || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) return undefined
  const parts = specifier.split("/")
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]
}

const verb = (reference: ImportAnalysis.ModuleReference): string =>
  reference.form === "export" ? "re-exports" : "imports"

const matchesAny = (value: string, globs: ReadonlyArray<string>): boolean =>
  globs.some((glob) => matchesGlob(value, glob))

/** Match the written module and, for relative references, its canonical path without parent segments. */
const matchesModule = (
  specifier: string,
  globs: ReadonlyArray<string>,
  sourcePath: string,
  normalizeRelative: boolean
): boolean =>
  matchesAny(specifier, globs) ||
  (normalizeRelative && /^\.\.?\//.test(specifier) &&
    matchesAny(posix.resolve("/", posix.dirname(sourcePath), specifier), globs))

/**
 * How a `forbidCalls` entry reads a call it names, or undefined when it does
 * not name it. `*.<member>` names every callee ending in `.<member>`, and any
 * other entry only its own text. A callee's last step reads `.<name>` or
 * `["<key>"]`, so an identifier after `*.` never matches part of a name. An
 * entry with arguments names only calls that lead with them.
 */
const calledAs = ({ arguments: required, callee }: CalleeEntry, call: ImportAnalysis.Call): string | undefined => {
  if (callee.startsWith("*.") ? !call.callee.endsWith(callee.slice(1)) : call.callee !== callee) return undefined
  if (required.length === 0) return call.callee
  return required.every((argument, index) => call.arguments?.[index] === argument)
    ? `${call.callee}(${required.join(", ")})`
    : undefined
}

/** The usage text and line of every way one analysis breaks one rule. */
const breaches = (
  rule: ImportRule,
  analysis: ImportAnalysis.Analysis,
  sourcePath: string
): ReadonlyArray<{ readonly line: number; readonly usage: string }> => {
  if (rule.kind === "forbidCalls") {
    const entries = rule.callees.map(calleeEntry)
    return analysis.calls.flatMap((call) => {
      if (rule.includeReferences !== true && call.reference) return []
      const named = entries.map((entry) => calledAs(entry, call)).find((name) => name !== undefined)
      return named === undefined
        ? []
        : [{ line: call.line, usage: `${call.reference ? "references" : "calls"} ${named}` }]
    })
  }
  const allowTypeOnly = rule.allowTypeOnly === true
  const found: Array<{ readonly line: number; readonly usage: string }> = []
  for (const reference of analysis.references) {
    const { specifier } = reference
    if (rule.kind === "forbidNames") {
      if (!matchesModule(specifier, rule.modules, sourcePath, rule.normalizeRelative === true)) continue
      for (const name of reference.names) {
        if (rule.names.includes(name.name) && !(allowTypeOnly && name.typeOnly)) {
          found.push({ line: name.line, usage: `${verb(reference)} ${name.name} from "${specifier}"` })
        }
      }
      for (const name of reference.members) {
        if (rule.names.includes(name.name) && !(allowTypeOnly && name.typeOnly)) {
          found.push({ line: name.line, usage: `uses ${name.binding}.${name.name} from "${specifier}"` })
        }
      }
      for (const use of reference.unnamed) {
        if (allowTypeOnly && use.typeOnly) continue
        found.push({
          line: use.line,
          usage: use.binding !== undefined
            ? `uses ${use.binding} from "${specifier}" without naming what it takes`
            : `${verb(reference)} every name of "${specifier}"`
        })
      }
      continue
    }
    if (allowTypeOnly && reference.typeOnly) continue
    if (rule.kind === "forbidHostModules") {
      if (
        specifier.startsWith("node:") || specifier.startsWith("bun:") || specifier === "bun" || isBuiltin(specifier)
      ) {
        found.push({ line: reference.line, usage: `${verb(reference)} "${specifier}"` })
      }
      continue
    }
    if (rule.kind === "forbid") {
      if (matchesModule(specifier, rule.modules, sourcePath, rule.normalizeRelative === true)) {
        found.push({ line: reference.line, usage: `${verb(reference)} "${specifier}"` })
      }
      continue
    }
    const name = packageName(specifier)
    if (name !== undefined && name !== specifier && matchesAny(name, rule.packages)) {
      found.push({ line: reference.line, usage: `${verb(reference)} "${specifier}", not the root "${name}"` })
    }
  }
  return found
}

/**
 * Every violation of `rules` in `sources`, by file, then line, then rule.
 *
 * Each source is parsed at most once, and only when a rule reads it.
 * Function references are read only when a `forbidCalls` rule sets
 * `includeReferences`, and call arguments only when one requires some.
 * Throws before parsing if any rule covers no source, naming every empty
 * rule and its patterns. An omitted `files` means `**\/*` for this report.
 *
 * @category check
 * @since 0.1.0
 */
export const check = (rules: ReadonlyArray<ImportRule>, sources: ReadonlyArray<Source>): ReadonlyArray<Violation> => {
  const scopes = rules.map((rule, index) => ({
    rule,
    index,
    sources: rule.files === undefined ? sources : sources.filter((source) => matchesAny(source.path, rule.files!))
  }))
  const empty = scopes.filter((scope) => scope.sources.length === 0).map(({ rule, index }) =>
    `ImportRules rule ${index} (${rule.kind}) matches no source files; files: ${
      JSON.stringify(rule.files ?? ["**/*"])
    }. ${rule.because}`
  )
  if (empty.length > 0) throw new Error(empty.join("\n"))
  const callRules = rules.filter((rule) => rule.kind === "forbidCalls")
  const references = callRules.some((rule) => rule.includeReferences === true)
  const callArguments = callRules.some((rule) => rule.callees.some((entry) => calleeEntry(entry).arguments.length > 0))
  const analyses = new Map<string, ImportAnalysis.Analysis>()
  const violations: Array<Violation> = []
  scopes.forEach(({ rule, index, sources: scoped }) => {
    const excused = new Set(rule.except)
    for (const source of scoped) {
      let analysis = analyses.get(source.path)
      if (analysis === undefined) {
        analysis = ImportAnalysis.analyze(source.path, source.text, references, callArguments)
        analyses.set(source.path, analysis)
      }
      const found = breaches(rule, analysis, source.path)
      // A listed source that breaks the rule is excused; one that does not stays in `excused`, to be reported.
      if (found.length > 0 && excused.delete(source.path)) continue
      for (const { line, usage } of found) {
        violations.push({ file: source.path, line, rule: index, kind: rule.kind, usage, because: rule.because })
      }
    }
    for (const file of excused) {
      const usage = "is listed in `except` and does not break the rule; remove it from the list"
      violations.push({ file, line: 1, rule: index, kind: rule.kind, usage, because: rule.because })
    }
  })
  return violations.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.rule - b.rule)
}

/**
 * One line of the report for a violation:
 * `- <package>/<file>:<line> <usage> (<kind>). <because>`.
 *
 * @category report
 * @since 0.1.0
 */
export const formatViolation = (packageDirectory: string, violation: Violation): string =>
  `- ${packageDirectory}/${violation.file}:${violation.line} ${violation.usage} (${violation.kind}). ${violation.because}`

/**
 * What a run reports, and the exit code it ends with.
 *
 * @category models
 * @since 0.1.0
 */
export interface Outcome {
  readonly exitCode: 0 | 1
  readonly output: string
}

/**
 * Checks one package's sources against its declared rules.
 *
 * `directory` is where the package's files are read; `packageDirectory` is
 * its workspace-relative path, which the report prefixes to every file.
 * Invalid rules throw, as {@link validateRules} does.
 *
 * @category check
 * @since 0.1.0
 */
export const run = (options: {
  readonly packageDirectory: string
  readonly directory: string
  readonly rules: unknown
}): Outcome => {
  const rules = validateRules(options.rules)
  const paths = listSources(options.directory)
  const violations = check(
    rules,
    paths.map((path) => ({ path, text: readFileSync(join(options.directory, path), "utf8") }))
  )
  const scope = `${rules.length} rule${rules.length === 1 ? "" : "s"} over ${paths.length} source file${
    paths.length === 1 ? "" : "s"
  }`
  if (violations.length === 0) {
    return { exitCode: 0, output: `ImportRules passed in ${options.packageDirectory}: ${scope}.` }
  }
  return {
    exitCode: 1,
    output: [
      `ImportRules failed in ${options.packageDirectory}: ${violations.length} violation${
        violations.length === 1 ? "" : "s"
      } of ${scope}.`,
      "",
      ...violations.map((violation) => formatViolation(options.packageDirectory, violation))
    ].join("\n")
  }
}
