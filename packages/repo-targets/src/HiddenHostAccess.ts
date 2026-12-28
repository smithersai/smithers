/**
 * Host access a bundler cannot see.
 *
 * The browser contract (`browser/browser-check.mjs`) bundles each browser
 * entry point and fails when the bundle resolves a `node:` built-in. Two
 * shapes reach the host without resolving anything, so a bundle that holds
 * them still builds and the gate passes:
 *
 * - a dynamic `import()` or `require()` whose specifier is an expression. The
 *   bundler cannot follow it, leaves it in place, and the runtime resolves it
 *   later. `@smthrs/sandbox` loaded `@smthrs/jj/node/NodeJj` this way, so the
 *   `@smthrs/flows` root passed the gate while carrying Node-only jj code.
 * - `process.getBuiltinModule`, which fetches a built-in at run time.
 *
 * {@link hiddenHostAccess} finds both in bundled code. A `getBuiltinModule`
 * call counts under any receiver, by member or by `["getBuiltinModule"]`, and
 * through a variable that holds the function. In a dependency's
 * module a `getBuiltinModule` call is taken as feature detection rather than
 * a dependency when the code still runs on a host without it: an optional
 * call, `process?.getBuiltinModule?.("x")`, or a call inside a `try` block
 * with a `catch` in the same function. Those are not reported there.
 *
 * A module the repository's platform rule governs, one of a workspace package
 * that is not a host package, gets no such allowance: the rule puts all
 * platform code in the host packages, feature-detected or not.
 * `@smthrs/sandbox` set V8 flags and built a VM context through an optional
 * `getBuiltinModule` call, and the allowance let it through. In a governed
 * module every read of `getBuiltinModule` is reported, and so are three shapes
 * a bundler resolves nothing for at all:
 *
 * - a read of the ambient `process`, `Bun` or `Deno` global: a free name, or a
 *   property of the global object, which `globalThis`, `global`, `self` and
 *   `window` all name;
 * - the global object used as a value, as in `read(globalThis)`,
 *   `[globalThis]` or `globalThis[key]`, because every later read through that
 *   value is out of sight. A variable or a parameter that starts as the global
 *   object, `const g = globalThis`, is another of its names, so `g.process` is
 *   reported like `globalThis.process`. A member read by constant text or a
 *   symbol, a destructuring by literal names, a comparison, `typeof`, and the
 *   `this` of `fetch.bind(globalThis)` keep the object in sight and pass;
 * - a `node:` or `bun:` module specifier written as a string. A specifier that
 *   is only compared, as in `name === "node:fs"` or
 *   `name.startsWith("node:")`, is not reported, because the comparison loads
 *   nothing.
 *
 * It reads syntax, so it cannot see code held in a string (`eval`,
 * `new Function("return process")`), the global object as the `this` of a
 * sloppy function, or a host object another module hands over. That other
 * module is reported when it is bundled and governed.
 *
 * Node loads this module directly through type stripping, so it uses only
 * erasable TypeScript.
 *
 * @since 0.1.0
 */

import ts from "typescript"

/**
 * How code reaches the host out of the bundler's sight.
 *
 * @category models
 * @since 0.1.0
 */
export type HiddenAccessKind =
  | "dynamic-import"
  | "require"
  | "builtin"
  | "ambient-global"
  | "global-object"
  | "host-module"

/**
 * One place bundled code reaches the host without the bundler resolving it.
 *
 * @category models
 * @since 0.1.0
 */
export interface HiddenAccess {
  readonly kind: HiddenAccessKind
  /** The access as written, cut to 80 characters. */
  readonly call: string
  /** The bundled module it sits in, from esbuild's `// <path>` markers, or `""` before the first. */
  readonly module: string
  /** The 1-based line in the bundle. */
  readonly line: number
}

/** A specifier the bundler resolves: a string literal or a template with no substitution. */
const literal = (argument: ts.Expression | undefined): boolean =>
  argument !== undefined && ts.isStringLiteralLike(argument)

/** Whether a `catch` in the same function handles errors from `node`. */
const insideTryWithCatch = (node: ts.Node): boolean => {
  let child = node
  for (let parent = node.parent; parent !== undefined; child = parent, parent = parent.parent) {
    if (ts.isFunctionLike(parent)) return false
    if (ts.isTryStatement(parent) && parent.tryBlock === child && parent.catchClause !== undefined) return true
  }
  return false
}

/** The expression inside any parentheses. */
const unwrapped = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrapped(node.expression) : node

/** The nearest parent that is not a parenthesis, and the child of it that holds `node`. */
const outward = (node: ts.Node): { readonly child: ts.Node; readonly parent: ts.Node } =>
  ts.isParenthesizedExpression(node.parent) ? outward(node.parent) : { child: node, parent: node.parent }

/** The literal name `node` reads off an object, `a.b` or `a["b"]`. */
const memberName = (node: ts.Node): string | undefined => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (!ts.isElementAccessExpression(node)) return undefined
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined
}

/** The literal name of a property, or `undefined` for a computed one. */
const keyName = (key: ts.PropertyName | ts.BindingName): string | undefined => {
  if (ts.isIdentifier(key) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text
  return ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression) ? key.expression.text : undefined
}

/** One property an object pattern takes: its node, and its name when that is literal. */
interface Taken {
  readonly node: ts.Node
  readonly name: string | undefined
}

/**
 * The properties an object pattern takes, whether it declares bindings,
 * `const { a: b } = value`, or assigns, `({ a: b } = value)`. A rest element
 * takes a property with no literal name.
 */
const takenBy = (pattern: ts.Node): ReadonlyArray<Taken> => {
  if (ts.isObjectBindingPattern(pattern)) {
    return pattern.elements.map((node) => ({
      node,
      name: node.dotDotDotToken === undefined ? keyName(node.propertyName ?? node.name) : undefined
    }))
  }
  if (!ts.isObjectLiteralExpression(pattern)) return []
  return pattern.properties.map((node) => ({
    node,
    name: ts.isSpreadAssignment(node) ? undefined : keyName(node.name)
  }))
}

/** The object pattern `value` is destructured by where it stands, if any. */
const patternOf = (value: ts.Node): ts.Node | undefined => {
  const { child, parent } = outward(value)
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) {
    return parent.initializer === child && ts.isObjectBindingPattern(parent.name) ? parent.name : undefined
  }
  return ts.isBinaryExpression(parent) && parent.right === child
      && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isObjectLiteralExpression(parent.left)
    ? parent.left
    : undefined
}

/** The function that fetches a built-in at run time. */
const builtinLoader = "getBuiltinModule"

/** Whether `node` takes `getBuiltinModule` off an object without calling it there. */
const takesBuiltinLoader = (node: ts.Node): boolean => {
  if (ts.isBindingElement(node)) return takenBy(node.parent).some((taken) => taken.node === node && taken.name === builtinLoader)
  if (memberName(node) !== builtinLoader) return false
  const { child, parent } = outward(node)
  return !(ts.isCallExpression(parent) && parent.expression === child)
}

/** The kind of hidden access `call` is, or `undefined` for an ordinary call. */
const kindOf = (
  call: ts.CallExpression,
  governed: boolean,
  declarationOf: (name: ts.Identifier) => ts.Declaration | undefined
): HiddenAccessKind | undefined => {
  const callee = unwrapped(call.expression)
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return literal(call.arguments[0]) ? undefined : "dynamic-import"
  if (ts.isIdentifier(callee) && (callee.text === "require" || callee.text === "__require")) {
    return literal(call.arguments[0]) ? undefined : "require"
  }
  if (memberName(callee) === builtinLoader) {
    return governed || call.questionDotToken === undefined && !insideTryWithCatch(call) ? "builtin" : undefined
  }
  // A governed module is reported where it takes the function, so only a
  // dependency's call through a variable is left to find.
  if (governed || !ts.isIdentifier(callee) || call.questionDotToken !== undefined || insideTryWithCatch(call)) {
    return undefined
  }
  const declaration = declarationOf(callee)
  if (declaration === undefined) return undefined
  const from = ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration
  return from !== undefined && takesBuiltinLoader(from) ? "builtin" : undefined
}

/** The runtime globals that are a host: Node's and Bun's `process`, `Bun`, and `Deno`. */
const hostGlobals: ReadonlySet<string> = new Set(["process", "Bun", "Deno"])

/** A `node:` or `bun:` module specifier. */
const hostModule = /^(?:node|bun):/

const equality = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken
])

/** Whether a string is only compared: `name === "node:fs"` or `name.startsWith("node:")`. A comparison yields a boolean and loads nothing. */
const isCompared = (node: ts.Node): boolean => {
  const { parent } = node
  if (ts.isBinaryExpression(parent)) return equality.has(parent.operatorToken.kind)
  return ts.isCallExpression(parent) && parent.expression !== node &&
    ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === "startsWith"
}

/** The names of the global object: the standard one, Node's, a worker's, and a window's. */
const globalObjects: ReadonlySet<string> = new Set(["globalThis", "global", "self", "window"])

/** What the bundle's own declarations say about its names. */
interface Names {
  /** The declaration in the bundle that `node`, a read, resolves to; `undefined` for a free name, which is a global. */
  readonly declarationOf: (node: ts.Identifier) => ts.Declaration | undefined
  /** The declarations that start as the global object, and their names, which are checked first. */
  readonly aliases: { readonly names: ReadonlySet<string>; readonly declarations: ReadonlySet<ts.Declaration> }
  /** Names the bundle assigns after declaring them, whose first value proves nothing. */
  readonly written: ReadonlySet<string>
}

/** Whether `node` is the global object: one of its names, an alias, or its own reference to itself, `globalThis.self`. */
const isGlobalObject = (node: ts.Node, names: Names): boolean => {
  if (ts.isParenthesizedExpression(node)) return isGlobalObject(node.expression, names)
  if (ts.isIdentifier(node)) {
    const global = globalObjects.has(node.text)
    if (!global && !names.aliases.names.has(node.text) || !isRead(node)) return false
    const declaration = names.declarationOf(node)
    return declaration === undefined ? global : names.aliases.declarations.has(declaration)
  }
  return globalObjects.has(memberName(node) ?? "")
    && isGlobalObject((node as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression, names)
}

/** The initializer of a variable that never changes, or `undefined`. */
const constantOf = (name: ts.Identifier, names: Names): ts.Expression | undefined => {
  const declaration = names.written.has(name.text) ? undefined : names.declarationOf(name)
  return declaration !== undefined && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined
}

/** The text of a property key: a string, or a variable that holds one and never changes. */
const keyText = (key: ts.Expression, names: Names): string | undefined => {
  const value = ts.isIdentifier(key) ? constantOf(key, names) : key
  return value !== undefined && ts.isStringLiteralLike(value) ? value.text : undefined
}

/** Whether a key is a symbol: `Symbol.iterator`, `Symbol.for("key")`, or a variable that holds one and never changes. */
const isSymbol = (key: ts.Expression, names: Names): boolean => {
  if (ts.isIdentifier(key)) {
    const value = constantOf(key, names)
    return value !== undefined && !ts.isIdentifier(value) && isSymbol(value, names)
  }
  const made = ts.isCallExpression(key) ? key.expression : key
  const receiver = ts.isPropertyAccessExpression(made) ? made.expression : made
  return ts.isIdentifier(receiver) && receiver.text === "Symbol" && names.declarationOf(receiver) === undefined
}

/** The method of `Object` or `Reflect` a call names, as in `Reflect.get(target, "name")`. */
const reflects = (node: ts.Node): node is ts.CallExpression => {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  const receiver = node.expression.expression
  return ts.isIdentifier(receiver) && (receiver.text === "Reflect" || receiver.text === "Object")
}

/**
 * Whether `node` names a host global on the global object: `globalThis.process`,
 * `globalThis["Bun"]`, `Reflect.get(globalThis, "Deno")`, `"Bun" in globalThis`,
 * or a property an object pattern takes, as in
 * `const { process: runtime } = globalThis`.
 */
const readsGlobalProperty = (node: ts.Node, names: Names): boolean => {
  const hostKey = (key: ts.Expression | undefined): boolean =>
    key !== undefined && hostGlobals.has(keyText(key, names) ?? "")
  if (ts.isPropertyAccessExpression(node)) return hostGlobals.has(node.name.text) && isGlobalObject(node.expression, names)
  if (ts.isElementAccessExpression(node)) return isGlobalObject(node.expression, names) && hostKey(node.argumentExpression)
  if (ts.isBinaryExpression(node)) {
    return node.operatorToken.kind === ts.SyntaxKind.InKeyword && isGlobalObject(node.right, names) && hostKey(node.left)
  }
  if (!reflects(node)) return false
  const [target, key] = node.arguments
  return target !== undefined && isGlobalObject(target, names) && hostKey(key)
}

/**
 * The properties a pattern takes off the global object that are host globals.
 * `value` is the global object the pattern destructures.
 */
const hostPropertiesTaken = (value: ts.Node): ReadonlyArray<ts.Node> => {
  const pattern = patternOf(value)
  return pattern === undefined
    ? []
    : takenBy(pattern).filter(({ name }) => name !== undefined && hostGlobals.has(name)).map(({ node }) => node)
}

/**
 * Whether the global object `node` stays in sight where it stands: whatever
 * is read off it is named there, or it gets another name that is followed.
 * Anything else, an argument, an element, a computed member, may read any
 * global out of sight.
 */
const staysInSight = (node: ts.Node, names: Names): boolean => {
  const { child, parent } = outward(node)
  const named = (key: ts.Expression | undefined): boolean =>
    key !== undefined && (ts.isNumericLiteral(key) || keyText(key, names) !== undefined || isSymbol(key, names))
  if (ts.isPropertyAccessExpression(parent) || ts.isTypeOfExpression(parent)) return true
  if (ts.isElementAccessExpression(parent)) return parent.expression === child && named(parent.argumentExpression)
  if (ts.isCallExpression(parent)) {
    if (parent.arguments[0] !== child) return false
    return ["apply", "bind", "call"].includes(memberName(parent.expression) ?? "")
      || reflects(parent) && named(parent.arguments[1])
  }
  const pattern = patternOf(node)
  if (pattern !== undefined) {
    return takenBy(pattern).every(({ name }) => name !== undefined && !globalObjects.has(name))
  }
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) return ts.isIdentifier(parent.name)
  return ts.isBinaryExpression(parent)
    && (equality.has(parent.operatorToken.kind) || parent.operatorToken.kind === ts.SyntaxKind.InKeyword)
}

/**
 * Whether `node`, a host global's name, is read where it stands, rather than
 * naming a property or declaring a binding. A shorthand property, `{ process }`,
 * is both: the name of the property and a read of the binding.
 */
const isRead = (node: ts.Identifier): boolean => {
  const parent = node.parent
  if (ts.isShorthandPropertyAssignment(parent)) return true
  if ((parent as { readonly name?: ts.Node }).name === node) return false
  return !(ts.isBindingElement(parent) && parent.propertyName === node)
}

/** The end of a path esbuild names with a space in it: without one of these, text with a space is prose. */
const sourceExtension = /\.(?:[cm]?[jt]sx?|vibex?|json|css)$/i

/**
 * The path in an esbuild module marker, `// <path>`, or `undefined` for any
 * other comment. A URL is no path, and a comment esbuild keeps for its
 * license is no marker.
 */
const markerPath = (comment: string): string | undefined => {
  const path = comment.slice("// ".length).trimEnd()
  if (!comment.startsWith("// ") || /^[a-z][a-z0-9+.-]*:\/\//i.test(path) || /(?:^|\s)@(?:license|preserve)\b/.test(path)) {
    return undefined
  }
  if (/\s/.test(path)) return /[/\\]/.test(path) && sourceExtension.test(path) ? path : undefined
  return /^(?:\S+[/\\]\S+|[\w-]+:\S+)$/.test(path) || /^[\w.-]+$/.test(path) && sourceExtension.test(path)
    ? path
    : undefined
}

/**
 * Where each bundled module starts, in order. esbuild writes a marker on its
 * own line before a module's first statement, so only a comment there counts.
 * The same text inside a string, a template or a function is the module's own.
 */
const markersOf = (source: ts.SourceFile): ReadonlyArray<readonly [position: number, path: string]> =>
  [...source.statements, source.endOfFileToken].flatMap((statement) =>
    (ts.getLeadingCommentRanges(source.text, statement.pos) ?? []).flatMap(({ end, kind, pos }) => {
      const ownLine = pos === 0 || source.text[pos - 1] === "\n"
      const path = kind === ts.SyntaxKind.SingleLineCommentTrivia && ownLine
        ? markerPath(source.text.slice(pos, end))
        : undefined
      return path === undefined ? [] : [[pos, path] as const]
    })
  )

/**
 * A checker over the one bundle, so a free name can be told from a binding the
 * bundle declares. With no default library and no resolution, the bundle is
 * the only file the program asks for.
 */
const checkerOf = (source: ts.SourceFile): ts.TypeChecker =>
  ts.createProgram({
    rootNames: [source.fileName],
    options: { allowJs: true, noLib: true, noResolve: true, types: [] },
    host: { ...ts.createCompilerHost({}), getSourceFile: () => source }
  }).getTypeChecker()

/** Reads the bundle's declarations once: which start as the global object, through any chain, and which names change. */
const namesOf = (source: ts.SourceFile): Names => {
  let checker: ts.TypeChecker | undefined
  const declarationOf = (node: ts.Identifier): ts.Declaration | undefined => {
    checker ??= checkerOf(source)
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node)
    return symbol?.declarations?.find((declaration) => declaration.getSourceFile() === source)
  }
  const written = new Set<string>()
  const candidates: Array<{ readonly name: string; readonly value: ts.Expression; readonly declaration: ts.Declaration }> = []
  /** Every name in an assignment's target, a pattern's keys included, which only makes a variable less constant. */
  const write = (target: ts.Node): void => {
    if (ts.isIdentifier(target)) written.add(target.text)
    else if (ts.isObjectLiteralExpression(target) || ts.isArrayLiteralExpression(target)) collect(target)
  }
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) written.add(node.text)
    ts.forEachChild(node, collect)
  }
  const visit = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && node.initializer !== undefined && ts.isIdentifier(node.name)) {
      const value = unwrapped(node.initializer)
      if (ts.isIdentifier(value) || memberName(value) !== undefined) {
        candidates.push({ name: node.name.text, value, declaration: node })
      }
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind
      if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) write(node.left)
    } else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) write(node.operand)
    else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) write(node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(source)
  const aliases = { names: new Set<string>(), declarations: new Set<ts.Declaration>() }
  const names: Names = { declarationOf, aliases, written }
  for (let before = -1; before !== aliases.declarations.size;) {
    before = aliases.declarations.size
    for (const { declaration, name, value } of candidates) {
      if (aliases.declarations.has(declaration) || !isGlobalObject(value, names)) continue
      aliases.names.add(name)
      aliases.declarations.add(declaration)
    }
  }
  return names
}

/**
 * Every place `code` reaches the host out of a bundler's sight, in source
 * order. `governed` says whether the platform rule governs the bundled module
 * at a path, as esbuild's `// <path>` markers name it.
 *
 * @category utilities
 * @since 0.1.0
 */
export const hiddenHostAccess = (
  code: string,
  governed: (module: string) => boolean
): ReadonlyArray<HiddenAccess> => {
  const source = ts.createSourceFile("bundle.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const markers = markersOf(source)
  const moduleAt = (position: number): string => {
    let current = ""
    for (const [index, path] of markers) {
      if (index > position) break
      current = path
    }
    return current
  }
  const names = namesOf(source)
  const found: Array<HiddenAccess & { readonly start: number; readonly end: number }> = []
  const report = (node: ts.Node, kind: HiddenAccessKind, module: string): void => {
    const start = node.getStart(source)
    found.push({
      kind,
      call: node.getText(source).slice(0, 80),
      module,
      line: source.getLineAndCharacterOfPosition(start).line + 1,
      start,
      end: node.getEnd()
    })
  }
  const visit = (node: ts.Node): void => {
    const governs = (): string | undefined => {
      const module = moduleAt(node.getStart(source))
      return governed(module) ? module : undefined
    }
    if (ts.isCallExpression(node)) {
      const module = moduleAt(node.getStart(source))
      const kind = kindOf(node, governed(module), names.declarationOf)
      if (kind !== undefined) report(node, kind, module)
    }
    if (takesBuiltinLoader(node)) {
      const module = governs()
      if (module !== undefined) report(node, "builtin", module)
    }
    if (ts.isIdentifier(node) && hostGlobals.has(node.text) && isRead(node)) {
      const module = governs()
      if (module !== undefined && names.declarationOf(node) === undefined) report(node, "ambient-global", module)
    } else if (readsGlobalProperty(node, names)) {
      const module = governs()
      if (module !== undefined) report(node, "ambient-global", module)
    } else if (ts.isStringLiteralLike(node) && hostModule.test(node.text) && !isCompared(node)) {
      const module = governs()
      if (module !== undefined) report(node, "host-module", module)
    } else if (!ts.isParenthesizedExpression(node) && isGlobalObject(node, names)) {
      const module = governs()
      if (module !== undefined) {
        for (const taken of hostPropertiesTaken(node)) report(taken, "ambient-global", module)
        if (!staysInSight(node, names)) report(outward(node).parent, "global-object", module)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .map(({ call, kind, line, module }) => ({ kind, call, module, line }))
}
