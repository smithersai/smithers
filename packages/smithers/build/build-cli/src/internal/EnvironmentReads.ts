/**
 * Static environment inputs of a JS or TS module. Only names are collected.
 * No source is evaluated and no value from the host enters the parser.
 *
 * @since 1.0.0
 * @private
 */

import { createHash } from "node:crypto"
import * as ts from "typescript-7/unstable/ast"
import { parseModules, syntaxExtension } from "./ParseModule.ts"

/**
 * Whether to parse an input as JavaScript or TypeScript.
 *
 * @private
 * @since 1.0.0
 */
export const isSource = (path: string): boolean => /\.(?:[cm]?[jt]s|[jt]sx|vibe)$/i.test(path)

/**
 * Match complete names so GITHUB_REF_NAME does not depend on GITHUB_REF too.
 *
 * @private
 * @since 1.0.0
 */
export const commandNames = (text: string): ReadonlySet<string> => new Set(text.match(/[A-Za-z_][A-Za-z0-9_]*/g))

const env = Symbol("env")
const runtime = Symbol("runtime")
const either = Symbol("runtime or environment")
const globalObj = Symbol("global")
type Value = string | typeof env | typeof runtime | typeof either | typeof globalObj | undefined
const mayBeEnv = (value: Value) => value === env || value === either
const mayBeRuntime = (value: Value) => value === runtime || value === either

const assignsAlias = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && (
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
    node.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ||
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken
  )

const processModule = (node: ts.Node) =>
  ts.isStringLiteral(node) && (node.text === "node:process" || node.text === "process")

const hasExportModifier = (node: ts.Node): boolean =>
  "modifiers" in node && Array.isArray((node as { modifiers?: ReadonlyArray<ts.ModifierLike> }).modifiers) &&
  (node as { modifiers: ReadonlyArray<ts.ModifierLike> }).modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)

/** A lexical constant is useful for both an alias of the object and a computed key. */
const reads = (source: ts.SourceFile, add: (name: string) => void, uncertain: () => void, complete: () => boolean) => {
  type Scope = Map<string, Value>
  const moduleScope: Scope = new Map()
  const parents = new WeakMap<ts.Node, ts.Node>()
  const scopes: Array<Scope> = [
    new Map<string, Value>([["process", runtime], ["Bun", runtime], ["globalThis", globalObj]]),
    moduleScope
  ]
  const varScopes = [moduleScope]
  const bindingScope = (name: string) => scopes.findLast((scope) => scope.has(name))
  const mergeAliases = (left: Value, right: Value): Value => {
    if (typeof left !== "symbol") return typeof right === "symbol" ? right : undefined
    // An alternative global object can lead to a second .process or .Bun
    // lookup. Neither the runtime nor the environment alone represents it.
    if (left === globalObj || right === globalObj) {
      if (typeof right === "symbol" && left !== right) uncertain()
      return globalObj
    }
    return typeof right === "symbol" && left !== right ? either : left
  }
  const resolve = (node: ts.Node): Value => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    if (ts.isIdentifier(node)) return bindingScope(node.text)?.get(node.text)
    if (
      ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertion(node) ||
      ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) || ts.isAwaitExpression(node)
    ) return resolve(node.expression)
    if (ts.isConditionalExpression(node)) {
      return mergeAliases(resolve(node.whenTrue), resolve(node.whenFalse))
    }
    if (ts.isTemplateExpression(node)) {
      let key = node.head.text
      for (const span of node.templateSpans) {
        const part = resolve(span.expression)
        if (typeof part !== "string" || key.length + part.length > 4096) return undefined
        key += part + span.literal.text
      }
      return key
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind
      if (op === ts.SyntaxKind.PlusToken) {
        const a = resolve(node.left)
        const b = resolve(node.right)
        // Bound constant folding, including repeated doubling in generated code.
        if (typeof a === "string" && typeof b === "string" && a.length + b.length <= 4096) return a + b
      }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        return mergeAliases(resolve(node.left), resolve(node.right))
      }
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return resolve(node.right)
    }
    if (assignsAlias(node)) {
      const value = resolve(node.right)
      if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) return value
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken) return value
      return mergeAliases(resolve(node.left), value)
    }
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) return runtime
    if (
      ts.isCallExpression(node) &&
      ((ts.isIdentifier(node.expression) && node.expression.text === "require") ||
        node.expression.kind === ts.SyntaxKind.ImportKeyword) &&
      node.arguments.length === 1 && processModule(node.arguments[0]!)
    ) return runtime
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const target = resolve(node.expression)
      const key = ts.isPropertyAccessExpression(node) ? node.name.text : resolve(node.argumentExpression)
      if (key === "env" && mayBeRuntime(target)) return env
      if (target === globalObj) {
        if (key === "process" || key === "Bun") return runtime
        if (key === "globalThis") return globalObj
      }
    }
    return undefined
  }
  const use = (value: Value) => {
    if (typeof value === "string") add(value)
    else uncertain()
  }
  // Assignments and var redeclarations may not execute. Within one scope
  // they can add an object identity but never discard a possible earlier
  // one. A declaration in another scope shadows the name independently.
  const bind = (name: string, value: Value, declaration?: Scope) => {
    if (declaration === undefined && typeof value !== "symbol") return
    // A var name belongs to the function, but its initializer writes the
    // nearest visible binding, which can be a same-named catch parameter.
    if (declaration !== undefined && !declaration.has(name)) declaration.set(name, undefined)
    const scope = bindingScope(name) ?? varScopes.at(-1)!
    const previous = scope.get(name)
    if (previous === undefined) scope.set(name, value)
    else if (typeof previous === "symbol") scope.set(name, mergeAliases(previous, value))
  }
  // Declarations use binding patterns. Assignments use object literals,
  // including a binary expression for a nested pattern with a default.
  const destructure = (
    pattern: ts.ObjectBindingPattern | ts.ObjectLiteralExpression,
    value: Value,
    declaration?: Scope
  ): void => {
    const entries = ts.isObjectBindingPattern(pattern) ? pattern.elements : pattern.properties
    for (const entry of entries) {
      if (ts.isSpreadAssignment(entry) || (ts.isBindingElement(entry) && entry.dotDotDotToken)) {
        if (mayBeEnv(value) || mayBeRuntime(value)) uncertain()
        continue
      }
      if (ts.isShorthandPropertyAssignment(entry) && ts.isIdentifier(entry.name)) {
        if (mayBeEnv(value)) add(entry.name.text)
        const nested = mergeAliases(
          mayBeRuntime(value) && entry.name.text === "env" ? env : undefined,
          entry.objectAssignmentInitializer === undefined ? undefined : resolve(entry.objectAssignmentInitializer)
        )
        bind(entry.name.text, nested, declaration)
        continue
      }
      const property = ts.isBindingElement(entry) ? entry.propertyName ?? entry.name! : entry.name
      const key = ts.isComputedPropertyName(property)
        ? resolve(property.expression)
        : ts.isIdentifier(property)
        ? property.text
        : resolve(property)
      if (mayBeEnv(value)) use(key)
      else if (mayBeRuntime(value) && typeof key !== "string") uncertain()
      const target = ts.isPropertyAssignment(entry) ? entry.initializer : entry.name!
      const binding = ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? target.left
        : target
      const defaultValue = ts.isBindingElement(entry) && entry.initializer !== undefined
        ? resolve(entry.initializer)
        : ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? resolve(target.right)
        : undefined
      const nested = mergeAliases(mayBeRuntime(value) && key === "env" ? env : undefined, defaultValue)
      if (ts.isObjectBindingPattern(binding) || ts.isObjectLiteralExpression(binding)) {
        destructure(binding, nested, declaration)
      } else if (ts.isIdentifier(binding)) bind(binding.text, nested, declaration)
      else if (mayBeEnv(nested) || mayBeRuntime(nested)) uncertain()
    }
  }
  // walk records the parent before visiting each child. Expressions and
  // assignment patterns are always below the SourceFile root.
  const isAssignmentTarget = (node: ts.Node): boolean => {
    let cur = node
    for (;;) {
      const parent = parents.get(cur)!
      if (
        (ts.isParenthesizedExpression(parent) && parent.expression === cur) ||
        (ts.isObjectLiteralExpression(parent)) ||
        (ts.isArrayLiteralExpression(parent)) ||
        (ts.isSpreadAssignment(parent) && parent.expression === cur) ||
        (ts.isPropertyAssignment(parent) && parent.initializer === cur) ||
        ts.isShorthandPropertyAssignment(parent)
      ) {
        cur = parent
        continue
      }
      if (assignsAlias(parent) && parent.left === cur) return true
      if ((ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === cur) return true
      return false
    }
  }
  const isNonValueNode = (node: ts.Node): boolean => {
    const parent = parents.get(node)!
    if (
      (ts.isVariableDeclaration(parent) || ts.isParameterDeclaration(parent) || ts.isBindingElement(parent) ||
        ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent) || ts.isMethodDeclaration(parent) ||
        ts.isPropertyDeclaration(parent) || ts.isGetAccessorDeclaration(parent) ||
        ts.isSetAccessorDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isInterfaceDeclaration(parent) ||
        ts.isTypeAliasDeclaration(parent) || parent.kind === ts.SyntaxKind.PropertySignature ||
        ts.isLabeledStatement(parent) ||
        ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) &&
      ("name" in parent && parent.name === node)
    ) return true
    if (ts.isBindingElement(parent) && parent.propertyName === node) return true
    if (
      ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent) || ts.isQualifiedName(parent)
    ) return true
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true
    if (ts.isPropertyAssignment(parent) && parent.name === node) return true
    if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
      return isAssignmentTarget(parent)
    }
    return isAssignmentTarget(node)
  }
  const safeParent = (node: ts.Expression): boolean => {
    const parent = parents.get(node)!
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) {
      return parent.operand === node
    }
    if (
      (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isTypeAssertion(parent) ||
        ts.isNonNullExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isAwaitExpression(parent) ||
        ts.isTypeOfExpression(parent) || ts.isExpressionStatement(parent)) &&
      parent.expression === node
    ) return true
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return true
    if (ts.isElementAccessExpression(parent) && parent.expression === node) return true
    if (ts.isConditionalExpression(parent)) return true
    if (
      (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) &&
      parent.expression === node
    ) return true
    if (ts.isForStatement(parent) && parent.condition === node) return true
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind
      if (op === ts.SyntaxKind.InKeyword && parent.right === node) return true
      if (
        op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken ||
        op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken ||
        op === ts.SyntaxKind.AmpersandAmpersandToken
      ) return true
      if (assignsAlias(parent) && parent.right === node) {
        return ts.isIdentifier(parent.left) || ts.isObjectLiteralExpression(parent.left)
      }
      return false
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
      const stmt = parents.get(parents.get(parent)!)
      if (stmt !== undefined && ts.isVariableStatement(stmt) && hasExportModifier(stmt)) return false
      return ts.isIdentifier(parent.name) || ts.isObjectBindingPattern(parent.name)
    }
    if (ts.isParameterDeclaration(parent) && parent.initializer === node) {
      return ts.isIdentifier(parent.name) || ts.isObjectBindingPattern(parent.name)
    }
    if (ts.isBindingElement(parent) && parent.initializer === node) return true
    return false
  }
  const walk = (node: ts.Node, parent?: ts.Node): void => {
    if (complete()) return
    if (parent !== undefined) parents.set(node, parent)
    if (ts.isTypeNode(node)) return
    const varScope = ts.isFunctionLikeDeclaration(node) || ts.isClassStaticBlockDeclaration(node) ||
      ts.isModuleBlock(node)
    const scoped = varScope || ts.isBlock(node) || ts.isCatchClause(node) || ts.isCaseBlock(node) ||
      ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)
    if (scoped) scopes.push(new Map())
    if (varScope) varScopes.push(scopes.at(-1)!)
    if (ts.isImportDeclaration(node) && processModule(node.moduleSpecifier)) {
      const clause = node.importClause
      if (clause?.name !== undefined) scopes.at(-1)!.set(clause.name.text, runtime)
      const bindings = clause?.namedBindings
      if (bindings !== undefined) {
        if (ts.isNamespaceImport(bindings)) scopes.at(-1)!.set(bindings.name.text, runtime)
        else {
          for (const item of bindings.elements) {
            if ((item.propertyName ?? item.name).text === "env") scopes.at(-1)!.set(item.name.text, env)
          }
        }
      }
    }
    if (ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)) {
      const value = node.initializer === undefined ? undefined : resolve(node.initializer)
      // Parameters and catch bindings belong to their own lexical scope.
      const parent = parents.get(node)
      const flags = parent !== undefined && ts.isVariableDeclarationList(parent) ? parent.flags : ts.NodeFlags.Let
      const declaration = (flags & ts.NodeFlags.BlockScoped) === 0 ? varScopes.at(-1)! : scopes.at(-1)!
      if (ts.isIdentifier(node.name)) {
        const constant = (flags & ts.NodeFlags.Const) !== 0
        bind(node.name.text, constant || typeof value === "symbol" ? value : undefined, declaration)
      } else if (ts.isObjectBindingPattern(node.name)) {
        destructure(node.name, value, declaration)
      }
    }
    if (assignsAlias(node)) {
      if (ts.isObjectLiteralExpression(node.left)) destructure(node.left, resolve(node.right))
      else if (ts.isIdentifier(node.left)) bind(node.left.text, resolve(node.right))
    }
    if (ts.isSpreadAssignment(node)) {
      const spreadValue = resolve(node.expression)
      if (mayBeEnv(spreadValue) || mayBeRuntime(spreadValue)) uncertain()
    }
    if (ts.isPropertyAccessExpression(node) && mayBeEnv(resolve(node.expression))) add(node.name.text)
    if (ts.isElementAccessExpression(node)) {
      const target = resolve(node.expression)
      if (mayBeEnv(target)) use(resolve(node.argumentExpression))
      else if (mayBeRuntime(target) && typeof resolve(node.argumentExpression) !== "string") uncertain()
    }
    if (
      ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      mayBeEnv(resolve(node.right))
    ) {
      use(resolve(node.left))
    }
    if (
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 && processModule(node.arguments[0]!) &&
      !(parents.get(node) !== undefined && ts.isAwaitExpression(parents.get(node)!))
    ) {
      uncertain()
    }
    if (ts.isExportSpecifier(node)) {
      const exported = bindingScope((node.propertyName ?? node.name).text)?.get((node.propertyName ?? node.name).text)
      if (mayBeEnv(exported) || mayBeRuntime(exported)) uncertain()
    }
    if (ts.isExpression(node) && !isNonValueNode(node)) {
      const value = resolve(node)
      if ((mayBeEnv(value) || mayBeRuntime(value)) && !safeParent(node)) uncertain()
    }
    node.forEachChild((child) => walk(child, node))
    if (varScope) varScopes.pop()
    if (scoped) scopes.pop()
  }
  walk(source)
}

/**
 * The variables GitHub gives another value for every run or commit. A record
 * that holds one of them answers no later run. `debug`, `esbuild`,
 * `cross-spawn` and Vite go through the whole environment whenever they load,
 * which names none of these. Of a recorded run it is a use only where a file
 * the run read also spells the variable's name, or the start of it that a
 * computed name is made from. The value itself is looked for in what the run
 * printed, passed to a program and left.
 *
 * @private
 * @since 1.0.0
 */
export const perRun: ReadonlyArray<string> = [
  "GITHUB_RUN_ATTEMPT",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_NUMBER",
  "GITHUB_SHA",
  "GITHUB_WORKFLOW_SHA"
]

/**
 * Where Vitest takes the commit as it loads, for the links to flaky tests in
 * the job summary, which is no part of a step's result. Without this no Vitest
 * run is answered at another commit. Any other mention of the commit in its
 * files counts, as one in a configuration or a reporter does, and so does the
 * value wherever it shows.
 */
const vitestFile = /\/node_modules\/vitest\/dist\//
const vitestLink = /\bcommitHash: ?process\.env\.GITHUB_SHA\b/g

/** A declaration file runs nothing. */
const declares = /\.d\.(?:[cm]?ts|vibe)$/i

/**
 * Finds which of some names a text spells: the whole name, or a start of it
 * with no more of a name after it, as in `process.env[`GITHUB_${key}`]` and
 * `"GITHUB" + suffix`. The text goes on in the next one, so a name at its end
 * is left to that.
 */
const spelledIn = (names: ReadonlyArray<string>) => {
  const forms = names.map((name) => {
    const [first = name] = name.split("_", 1)
    const starts = [...name.matchAll(/_/g)].map((match) => name.slice(0, match.index + 1))
    return [name, new RegExp(`(?:${[first, ...starts, name].join("|")})[^A-Za-z0-9_]`)] as const
  })
  const roots = [...new Set(names.map((name) => name.split("_", 1)[0]!))]
  return {
    /** The most characters of a text that a name can begin in and not end in. */
    overlap: names.reduce((length, name) => Math.max(length, name.length), 0),
    in: (bytes: Buffer): ReadonlyArray<string> => {
      if (!roots.some((root) => bytes.includes(root))) return []
      const text = bytes.toString("latin1")
      return forms.filter(([, pattern]) => pattern.test(text)).map(([name]) => name)
    }
  }
}

/**
 * Maximum source bytes in one batch for the native parser.
 *
 * @private
 * @since 1.0.0
 */
export const sourceLimit = 8 * 1024 * 1024

type ModuleAnalysis = "uncertain" | ReadonlyArray<string>

interface CacheEntry {
  readonly value: ModuleAnalysis
  readonly bytes: number
}

const maxCacheBytes = 4 * 1024 * 1024
const maxEntryBytes = 16 * 1024
const moduleCache = new Map<string, CacheEntry>()
let cachedBytes = 0

const analysisBytes = (key: string, value: ModuleAnalysis): number => {
  let total = key.length * 2 + 64
  if (value === "uncertain") return total + 18
  for (const name of value) total += name.length * 2 + 16
  return total
}

const readCache = (key: string): ModuleAnalysis | undefined => {
  const entry = moduleCache.get(key)
  if (entry === undefined) return undefined
  moduleCache.delete(key)
  moduleCache.set(key, entry)
  return entry.value
}

const writeCache = (key: string, value: ModuleAnalysis): void => {
  const bytes = analysisBytes(key, value)
  if (bytes > maxEntryBytes) return
  const existing = moduleCache.get(key)
  if (existing !== undefined) {
    cachedBytes -= existing.bytes
    moduleCache.delete(key)
  }
  while (cachedBytes + bytes > maxCacheBytes) {
    const oldestKey = moduleCache.keys().next().value!
    cachedBytes -= moduleCache.get(oldestKey)!.bytes
    moduleCache.delete(oldestKey)
  }
  moduleCache.set(key, { value, bytes })
  cachedBytes += bytes
}

const moduleKey = (path: string, digest: string): string => `${syntaxExtension(path)}\0${digest}`

/**
 * The syntax walk starts from a runtime binding, import.meta or an import of process. A bare
 * "env" elsewhere (as in "environment") cannot introduce one. Leave all escapes and every
 * occurrence of these roots to the parser, including import followed by Unicode whitespace.
 */
const mayReadEnvironment = (bytes: Buffer): boolean =>
  bytes.includes("process") || bytes.includes("Bun") || bytes.includes("globalThis") ||
  bytes.includes("import") || bytes.includes("\\")

/**
 * Collect the supplied names read by a group of modules. Keep all names if
 * a module may read any of them, if the compiler fails or if a source exceeds
 * the batch limit, except those of `changing` that no file spells. Only a
 * caller that also looks for a value in what a run did may give `changing`
 * ({@link perRun}).
 *
 * @private
 * @since 1.0.0
 */
export const collect = (
  names: ReadonlyArray<string>,
  parse = parseModules,
  changing: ReadonlyArray<string> = []
) => {
  const useCache = parse === parseModules
  const candidates = new Set(names)
  const found = new Set<string>()
  const sought = changing.filter((name) => candidates.has(name))
  const spelling = spelledIn(sought)
  const spelled = new Set<string>()
  // Once a source may read any name, only what the files spell is left to find: no more of them are parsed.
  let anyName = false
  const spells = (bytes: Buffer) => {
    for (const name of spelling.in(bytes)) {
      spelled.add(name)
      if (anyName) found.add(name)
    }
  }
  const pending: Array<{ readonly path: string; readonly text: string }> = []
  const pendingKeys: Array<string> = []
  const queued = new Set<string>()
  let size = 0
  const complete = () => found.size === candidates.size
  const clearPending = () => {
    pending.length = 0
    pendingKeys.length = 0
    queued.clear()
    size = 0
  }
  /** A caller that could not read a source keeps every name. */
  const uncertain = () => {
    for (const name of candidates) found.add(name)
    clearPending()
  }
  const settled = () => anyName || complete()
  const dynamic = () => {
    anyName = true
    for (const name of candidates) if (!sought.includes(name) || spelled.has(name)) found.add(name)
    clearPending()
  }
  const apply = (analysis: ModuleAnalysis) => {
    if (analysis === "uncertain") {
      dynamic()
      return
    }
    for (const name of analysis) {
      if (candidates.has(name)) found.add(name)
    }
    if (complete()) clearPending()
  }
  const flush = () => {
    if (pending.length === 0) return
    const batch = pending.slice()
    const keys = pendingKeys.slice()
    clearPending()
    try {
      const trees = parse(batch)
      for (let index = 0; index < trees.length; index++) {
        if (!useCache) {
          reads(
            trees[index]!,
            (name) => {
              if (candidates.has(name)) found.add(name)
            },
            dynamic,
            settled
          )
        } else {
          let fileUncertain = false
          let walkedCompletely = true
          const fileNames = new Set<string>()
          reads(
            trees[index]!,
            (name) => {
              if (candidates.has(name)) found.add(name)
              fileNames.add(name)
            },
            () => {
              fileUncertain = true
              dynamic()
            },
            () => {
              if (fileUncertain) return true
              if (settled()) {
                walkedCompletely = false
                return true
              }
              return false
            }
          )
          if (fileUncertain) {
            writeCache(keys[index]!, "uncertain")
          } else if (walkedCompletely) {
            writeCache(keys[index]!, Object.freeze([...fileNames]))
          }
        }
        if (settled()) break
      }
    } catch {
      dynamic()
    }
  }
  /** The end of a text, with what shows a name there is whole. */
  const ending = (bytes: Buffer) => Buffer.concat([bytes.subarray(-spelling.overlap), Buffer.from("\n")])
  /**
   * Looks for what a file spells as its blocks go by, for a file that is not held whole; `undefined` when nothing is
   * left to look for. `source` looks for itself. The last call gives no block.
   */
  const seeker = (path: string): ((block?: Buffer) => void) | undefined => {
    if (sought.every((name) => found.has(name)) || declares.test(path) || vitestFile.test(path)) return undefined
    let tail = Buffer.alloc(0)
    return (block) => {
      if (block === undefined) return spells(ending(tail))
      // A name that begins in one block and ends in the next, then the names whole in this one.
      spells(Buffer.concat([tail, block.subarray(0, spelling.overlap + 1)]))
      spells(block)
      tail = Buffer.from(
        block.length < spelling.overlap
          ? Buffer.concat([tail, block]).subarray(-spelling.overlap)
          : block.subarray(-spelling.overlap)
      )
    }
  }
  /** Whether `source` has a use for a module: not once only what the files spell is left, but for Vitest's own. */
  const wants = (path: string) => !complete() && (!anyName || vitestFile.test(path))
  /** `digest` is the SHA-256 of `bytes` in hex, from a caller that already took it over these same bytes. */
  const source = (path: string, bytes: Buffer, digest?: string) => {
    if (complete() || declares.test(path)) return
    if (sought.includes("GITHUB_SHA") && vitestFile.test(path)) {
      const text = bytes.toString("latin1")
      const other = text.replaceAll(vitestLink, "commitHash: undefined")
      if (other !== text) {
        bytes = Buffer.from(other, "latin1")
        digest = undefined
      }
    }
    if (sought.length > 0) {
      spells(bytes)
      spells(ending(bytes))
    }
    if (anyName) return
    if (
      !bytes.includes("env") && !bytes.includes("\\u") && !bytes.includes("\\x") &&
      !bytes.includes("process") && !bytes.includes("Bun") && !bytes.includes("import.meta") &&
      !bytes.includes("globalThis")
    ) return
    if (bytes.length > sourceLimit) return dynamic()
    if (!mayReadEnvironment(bytes)) return
    let key: string | undefined
    if (useCache) {
      key = moduleKey(path, digest ?? createHash("sha256").update(bytes).digest("hex"))
      const cached = readCache(key)
      if (cached !== undefined) {
        apply(cached)
        return
      }
      if (queued.has(key)) return
    }
    if (size + bytes.length > sourceLimit || pending.length >= 128) flush()
    if (settled()) return
    size += bytes.length
    pending.push({ path, text: bytes.toString("utf8") })
    if (key !== undefined) {
      pendingKeys.push(key)
      queued.add(key)
    }
  }
  const finish = () => {
    flush()
    return found
  }
  return { source, seeker, wants, tooLarge: dynamic, uncertain, finish, complete, anyName: () => anyName }
}
