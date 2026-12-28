/**
 * Reads a TypeScript or JavaScript source's module references and calls with
 * the TypeScript compiler API. {@link ../ImportAnalysis.ts} documents what is
 * recorded; `VibeImports.ts` records the same from VibeLang's tree.
 *
 * Node loads this module directly through type stripping, so it uses only
 * erasable TypeScript.
 *
 * @since 0.1.0
 */

import ts from "typescript"
import type { Analysis, ReferencedName } from "../ImportAnalysis.ts"
import type { OpenReference, StaticText } from "./ReferenceRecorder.ts"
import { isCreateRequire, isLoader, keyText, recorder } from "./ReferenceRecorder.ts"

/**
 * The parser's script kind for a TypeScript or JavaScript file name.
 */
const scriptKind = (file: string): ts.ScriptKind => {
  if (file.endsWith(".tsx") || file.endsWith(".vibex")) return ts.ScriptKind.TSX
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX
  if (/\.(?:[mc]?ts|vibe)$/.test(file)) return ts.ScriptKind.TS
  return ts.ScriptKind.JS
}

/** An expression with its parentheses and type and non-null assertions removed. */
const unwrap = (expression: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
    ? unwrap(expression.expression)
    : expression

/** A receiver as text: a call ends in `()`, and anything that is not a callee reads as `(…)`. */
const receiverText = (expression: ts.Expression): string => {
  const receiver = unwrap(expression)
  if (ts.isCallExpression(receiver)) return `${receiverText(receiver.expression)}()`
  return calleeText(receiver) ?? "(…)"
}

/** The callee of a call as text, or undefined when it does not end in a name. */
const calleeText = (expression: ts.Expression): string | undefined => {
  const callee = unwrap(expression)
  if (ts.isIdentifier(callee)) return callee.text
  if (callee.kind === ts.SyntaxKind.ThisKeyword) return "this"
  if (callee.kind === ts.SyntaxKind.SuperKeyword) return "super"
  if (ts.isPropertyAccessExpression(callee)) return `${receiverText(callee.expression)}.${callee.name.text}`
  if (ts.isElementAccessExpression(callee)) {
    const key = callee.argumentExpression
    return ts.isStringLiteralLike(key) ? `${receiverText(callee.expression)}${keyText(key.text)}` : undefined
  }
  return undefined
}

/** An argument as text: a string keeps its quotes, a name reads as a callee does, and anything else as `(…)`. */
const argumentText = (argument: ts.Expression): string => {
  const value = unwrap(argument)
  return ts.isStringLiteralLike(value) ? JSON.stringify(value.text) : calleeText(value) ?? "(…)"
}

/** What an expression contributes to a string known without running the source. */
const staticText = (node: ts.Node): StaticText<ts.Node> | undefined => {
  const value = unwrap(node as ts.Expression)
  if (ts.isStringLiteralLike(value)) return { text: value.text }
  if (ts.isIdentifier(value)) return { constant: value.text }
  if (ts.isTemplateExpression(value)) {
    return { parts: [value.head.text, ...value.templateSpans.flatMap((span) => [span.expression, span.literal.text])] }
  }
  return ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken
    ? { parts: [value.left, value.right] }
    : undefined
}

/**
 * {@link ../ImportAnalysis.ts}'s `analyze` for every source but a `.vibe` module.
 *
 * @private
 * @since 1.0.0
 */
export const analyzeTypeScript = (
  file: string,
  text: string,
  includeReferences: boolean,
  includeArguments: boolean
): Analysis => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file))
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const { add, bindings, calls, declareLoader, declareValue, finish, load } = recorder<ts.Node>({
    start: (node) => node.getStart(source),
    lineOf,
    staticText
  })
  const declared = new Set<ts.Node>()

  const addImport = (node: ts.ImportDeclaration & { readonly moduleSpecifier: ts.StringLiteral }): void => {
    const clause = node.importClause
    const typeOnly = clause?.isTypeOnly ?? false
    const reference = add(node, node.moduleSpecifier.text, "import", typeOnly)
    if (clause?.name !== undefined) {
      reference.names.push({ name: "default", typeOnly, line: lineOf(clause.name) })
      bindings.set(clause.name.text, reference)
    }
    const named = clause?.namedBindings
    if (named !== undefined && ts.isNamespaceImport(named)) {
      bindings.set(named.name.text, reference)
    } else if (named !== undefined) {
      for (const element of named.elements) {
        const name = (element.propertyName ?? element.name).text
        reference.names.push({ name, typeOnly: typeOnly || element.isTypeOnly, line: lineOf(element) })
        if (name === "default") bindings.set(element.name.text, reference)
      }
    }
    if (includeReferences) {
      for (const name of reference.names) {
        if (!name.typeOnly) {
          calls.push({ callee: `${node.moduleSpecifier.text}.${name.name}`, line: name.line, reference: true })
        }
      }
    }
  }

  const addImportEquals = (
    node: ts.ImportEqualsDeclaration & { readonly moduleReference: ts.ExternalModuleReference }
  ): void => {
    const reference = add(
      node,
      (node.moduleReference.expression as ts.StringLiteral).text,
      "import-equals",
      node.isTypeOnly
    )
    bindings.set(node.name.text, reference)
  }

  const isModuleImport = (
    node: ts.Node
  ): node is ts.ImportDeclaration & { readonly moduleSpecifier: ts.StringLiteral } =>
    ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)

  const isRequireImport = (
    node: ts.Node
  ): node is ts.ImportEqualsDeclaration & { readonly moduleReference: ts.ExternalModuleReference } =>
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference) &&
    ts.isStringLiteral(node.moduleReference.expression)

  // Top-level imports first, so a member read above its import still binds.
  for (const statement of source.statements) {
    if (isModuleImport(statement)) addImport(statement)
    else if (isRequireImport(statement)) addImportEquals(statement)
    else continue
    declared.add(statement)
  }

  /** TypeScript represents the left side of a destructuring assignment as an object literal. */
  const destructuring = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined && ts.isObjectBindingPattern(node.name)) {
      return { pattern: node.name, value: node.initializer }
    }
    if (
      ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isObjectLiteralExpression(node.left)
    ) {
      return { pattern: node.left, value: node.right }
    }
    return undefined
  }

  /** The names an object pattern takes; keepKnown retains known properties beside rest or computed keys. */
  const patternNames = (
    pattern: ts.ObjectBindingPattern | ts.ObjectLiteralExpression,
    keepKnown = false
  ): Array<ReferencedName> | undefined => {
    const names: Array<ReferencedName> = []
    for (const element of ts.isObjectBindingPattern(pattern) ? pattern.elements : pattern.properties) {
      const key = ts.isBindingElement(element) ? element.propertyName ?? element.name : element.name
      const name = key === undefined || (ts.isBindingElement(element) && element.dotDotDotToken !== undefined)
        ? undefined
        : ts.isIdentifier(key) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
        ? key.text
        : ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression)
        ? key.expression.text
        : undefined
      if (name === undefined) {
        if (keepKnown) continue
        return undefined
      }
      names.push({ name, typeOnly: false, line: lineOf(element) })
    }
    return names
  }

  /**
   * The names the source takes from a module value: a member read, a string
   * key, or a destructuring. Undefined when it uses the value any other way.
   */
  const taken = (value: ts.Node): Array<ReferencedName> | undefined => {
    const parent = value.parent
    if (ts.isPropertyAccessExpression(parent) && parent.expression === value) {
      return [{ name: parent.name.text, typeOnly: false, line: lineOf(parent) }]
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === value) {
      const key = parent.argumentExpression
      return ts.isStringLiteralLike(key) ? [{ name: key.text, typeOnly: false, line: lineOf(parent) }] : undefined
    }
    const source = destructuring(parent)
    if (source?.value !== value) return undefined
    // An assignment used as a value passes on the whole module.
    if (ts.isBinaryExpression(parent) && !ts.isExpressionStatement(outermost(parent).parent)) return undefined
    return patternNames(source.pattern)
  }

  /** The node an expression's value leaves through, past parentheses and type and non-null assertions. */
  const outermost = (node: ts.Node): ts.Node =>
    ts.isParenthesizedExpression(node.parent) ||
      ts.isNonNullExpression(node.parent) ||
      ts.isAsExpression(node.parent) ||
      ts.isSatisfiesExpression(node.parent) ||
      ts.isTypeAssertionExpression(node.parent)
      ? outermost(node.parent)
      : node

  /** The target of a destructured property is written, while a computed key or default value is read. */
  const isPatternTarget = (node: ts.Node): boolean => {
    const parent = node.parent
    if (
      ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === node
    ) {
      return isPatternTarget(parent)
    }
    if (
      (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
      ts.isSpreadAssignment(parent)
    ) {
      const pattern = parent.parent
      return destructuring(pattern.parent)?.pattern === pattern
    }
    return false
  }

  /** Whether an identifier refers to a value, rather than naming a declaration, a property or a label, or a type. */
  const isReference = (node: ts.Identifier): boolean => {
    if (isPatternTarget(node)) return false
    const parent = node.parent as ts.Node & {
      readonly name?: ts.Node
      readonly propertyName?: ts.Node
      readonly label?: ts.Node
    }
    if (ts.isShorthandPropertyAssignment(parent)) return true
    if (ts.isExportSpecifier(parent)) {
      return parent.parent.parent.moduleSpecifier === undefined && (parent.propertyName ?? parent.name) === node
    }
    if (ts.isQualifiedName(parent)) return parent.left === node
    if (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isImportTypeNode(parent)) return false
    return parent.name !== node && parent.propertyName !== node && parent.label !== node
  }

  /** Records a use of a namespace or default binding: the members it reads, or that it takes them all. */
  const use = (node: ts.Identifier, reference: OpenReference): void => {
    if (!isReference(node)) return
    const binding = node.text
    const typeOnly = ts.isExportSpecifier(node.parent) &&
      (node.parent.isTypeOnly || node.parent.parent.parent.isTypeOnly)
    if (ts.isQualifiedName(node.parent)) {
      reference.members.push({ name: node.parent.right.text, binding, typeOnly: true, line: lineOf(node.parent) })
      return
    }
    const names = taken(outermost(node))
    if (names === undefined) reference.unnamed.push({ binding, typeOnly, line: lineOf(node) })
    else reference.members.push(...names.map((name) => ({ ...name, binding })))
  }

  const visit = (node: ts.Node): void => {
    if (includeReferences) {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const value = outermost(node)
        const called = ts.isCallExpression(value.parent) && value.parent.expression === value
        const callee = calleeText(node)
        if (!called && callee !== undefined) calls.push({ callee, line: lineOf(node), reference: true })
      } else {
        const source = destructuring(node)
        if (source !== undefined) {
          for (const name of patternNames(source.pattern, true)!) {
            calls.push({ callee: `${receiverText(source.value)}.${name.name}`, line: name.line, reference: true })
          }
        }
      }
    }
    if (declared.has(node)) {
      // Already read above; its children hold no other reference.
    } else if (isModuleImport(node)) {
      addImport(node)
    } else if (isRequireImport(node)) {
      addImportEquals(node)
    } else if (
      ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const names: Array<ReferencedName> = []
      if (node.exportClause !== undefined && ts.isNamedExports(node.exportClause)) {
        for (const element of node.exportClause.elements) {
          names.push({
            name: (element.propertyName ?? element.name).text,
            typeOnly: node.isTypeOnly || element.isTypeOnly,
            line: lineOf(element)
          })
        }
      }
      const reference = add(node, node.moduleSpecifier.text, "export", node.isTypeOnly, names)
      if (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) {
        reference.unnamed.push({ typeOnly: node.isTypeOnly, line: reference.line })
      }
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        let qualifier = node.qualifier
        while (qualifier !== undefined && ts.isQualifiedName(qualifier)) qualifier = qualifier.left
        add(
          node,
          node.argument.literal.text,
          "import-type",
          true,
          qualifier === undefined ? [] : [{ name: qualifier.text, typeOnly: true, line: lineOf(node) }]
        )
      }
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const first = node.arguments?.[0]
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) load(node, "dynamic-import", first)
      else {
        const callee = calleeText(node.expression)
        const inner = unwrap(node.expression)
        if (
          (callee !== undefined && isLoader(callee)) ||
          (ts.isCallExpression(inner) && isCreateRequire(calleeText(inner.expression)))
        ) load(node, "require", first)
        else if (ts.isIdentifier(inner)) load(node, "require", first, inner.text)
        if (callee !== undefined && ts.isCallExpression(node)) {
          calls.push({
            callee,
            line: lineOf(node),
            ...(includeArguments ? { arguments: node.arguments.map(argumentText) } : {})
          })
        }
      }
    } else if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      const constant = ts.isVariableDeclaration(node) && (ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const) !== 0
      const value = ts.isVariableDeclaration(node) && node.initializer !== undefined ? unwrap(node.initializer) : undefined
      if (value !== undefined && ts.isCallExpression(value) && isCreateRequire(calleeText(value.expression))) {
        declareLoader(node.name.text)
      }
      declareValue(node.name.text, constant ? value : undefined)
    } else if (ts.isIdentifier(node)) {
      if (includeReferences && isReference(node)) {
        const value = outermost(node)
        const called = ts.isCallExpression(value.parent) && value.parent.expression === value
        if (!called) calls.push({ callee: node.text, line: lineOf(node), reference: true })
      }
      const reference = bindings.get(node.text)
      if (reference !== undefined) use(node, reference)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return finish()
}
