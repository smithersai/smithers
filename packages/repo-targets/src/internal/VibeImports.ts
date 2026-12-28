/**
 * Reads a VibeLang `.vibe` module's references and calls with VibeLang's own
 * parser. It records what `TypeScriptImports.ts` records from TypeScript's
 * tree; {@link ../ImportAnalysis.ts} documents both.
 *
 * Node loads this module directly through type stripping, so it uses only
 * erasable TypeScript.
 *
 * @since 0.1.0
 */

/// <reference path="../vibelang-eslint.d.ts" />

import { parseESTree } from "vibelang/eslint"
import type { Analysis, ReferencedName } from "../ImportAnalysis.ts"
import type { OpenReference, StaticText } from "./ReferenceRecorder.ts"
import { isCreateRequire, isLoader, keyText, recorder } from "./ReferenceRecorder.ts"

/**
 * The parts of VibeLang's ESTree nodes {@link analyzeVibe} reads. A field
 * exists only on the node types that define it, so check `type` first; a field
 * not named here is `unknown`.
 */
interface EsNode {
  readonly type: string
  readonly range: readonly [number, number]
  readonly arguments: ReadonlyArray<EsNode>
  readonly body: ReadonlyArray<EsNode>
  readonly callee: EsNode
  readonly computed: boolean
  readonly exportKind: "type" | "value"
  readonly expression: EsNode
  readonly expressions: ReadonlyArray<EsNode>
  readonly id: EsNode
  readonly imported: EsNode
  readonly importKind: "type" | "value"
  readonly init: EsNode | null | undefined
  readonly key: EsNode
  readonly kind: string
  readonly left: EsNode
  readonly local: EsNode
  readonly moduleReference: EsNode
  readonly name: string
  readonly object: EsNode
  readonly operator: string
  readonly properties: ReadonlyArray<EsNode>
  readonly property: EsNode
  readonly qualifier: EsNode | null | undefined
  readonly quasis: ReadonlyArray<{ readonly value: { readonly cooked: string } }>
  readonly right: EsNode
  readonly source: EsNode | null | undefined
  readonly specifiers: ReadonlyArray<EsNode>
  readonly synthesized: boolean | undefined
  readonly [key: string]: unknown
}

const isEsNode = (value: unknown): value is EsNode =>
  typeof value === "object" && value !== null && typeof (value as EsNode).type === "string" &&
  Array.isArray((value as EsNode).range)

/** A node's children with the keys that hold them, in source order, so a walk reads calls outermost first as the TypeScript walk does. */
const esChildren = (node: EsNode): ReadonlyArray<readonly [string, EsNode]> =>
  Object.entries(node)
    .filter(([key]) => key !== "parent")
    .flatMap(([key, value]) =>
      (Array.isArray(value) ? value : [value]).map((child): readonly [string, unknown] => [key, child])
    )
    .filter((entry): entry is readonly [string, EsNode] => isEsNode(entry[1]))
    .sort(([, a], [, b]) => a.range[0] - b.range[0] || b.range[1] - a.range[1])

/** The string a literal or a template with no substitutions holds. */
const esString = (node: EsNode | null | undefined): string | undefined => {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]!.value.cooked
  return undefined
}

/** The export a specifier names, an identifier or, in `{ "a-b" as c }`, a string. */
const exportedName = (node: EsNode): string => esString(node) ?? node.name

const esWrappers = [
  "ParenthesizedExpression",
  "ChainExpression",
  "TSNonNullExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion"
]

const esUnwrap = (node: EsNode): EsNode =>
  esWrappers.includes(node.type) ? esUnwrap(node.expression) : node

/** `try x`, and the other forms the compiler writes as calls, are no call the author wrote. */
const isSynthesized = (node: EsNode): boolean =>
  node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.synthesized === true

const esReceiver = (node: EsNode): string => {
  const receiver = esUnwrap(node)
  if (isSynthesized(receiver)) return "(…)"
  if (receiver.type === "CallExpression") return `${esReceiver(receiver.callee)}()`
  return esCallee(receiver) ?? "(…)"
}

const esCallee = (node: EsNode): string | undefined => {
  const callee = esUnwrap(node)
  if (callee.type === "Identifier") return callee.name
  if (callee.type === "ThisExpression") return "this"
  if (callee.type === "Super") return "super"
  if (callee.type !== "MemberExpression") return undefined
  if (!callee.computed) {
    return `${esReceiver(callee.object)}.${
      callee.property.type === "PrivateIdentifier" ? "#" : ""
    }${callee.property.name}`
  }
  const key = esString(callee.property)
  if (key === undefined) return undefined
  return `${esReceiver(callee.object)}${keyText(key)}`
}

/** An argument as text: a string keeps its quotes, a name reads as a callee does, and anything else as `(…)`. */
const esArgument = (argument: EsNode): string => {
  const text = esString(esUnwrap(argument))
  return text === undefined ? esCallee(argument) ?? "(…)" : JSON.stringify(text)
}

/** What an expression contributes to a string known without running the source. */
const esStaticText = (node: EsNode): StaticText<EsNode> | undefined => {
  const value = esUnwrap(node)
  const text = esString(value)
  if (text !== undefined) return { text }
  if (value.type === "Identifier") return { constant: value.name }
  if (value.type === "TemplateLiteral") {
    return {
      parts: value.quasis.flatMap((quasi, index) => [
        quasi.value.cooked,
        ...value.expressions.slice(index, index + 1)
      ])
    }
  }
  return value.type === "BinaryExpression" && value.operator === "+" ? { parts: [value.left, value.right] } : undefined
}

/**
 * {@link ../ImportAnalysis.ts}'s `analyze` for a `.vibe` module.
 *
 * @private
 * @since 1.0.0
 */
export const analyzeVibe = (
  file: string,
  text: string,
  includeReferences: boolean,
  includeArguments: boolean
): Analysis => {
  const program = parseESTree(text, file) as EsNode
  const lineOf = (node: EsNode): number => text.slice(0, node.range[0]).split("\n").length
  const { add, bindings, calls, declareLoader, declareValue, finish, load } = recorder<EsNode>({
    start: (node) => node.range[0],
    lineOf,
    staticText: esStaticText
  })
  const declared = new Set<EsNode>()
  /** Each visited node's parent and the key that holds it; VibeLang's nodes carry no parent. */
  const parents = new Map<EsNode, { readonly node: EsNode; readonly key: string }>()

  const addImport = (node: EsNode): void => {
    if (node.source?.type !== "Literal" || typeof node.source.value !== "string") return
    const typeOnly = node.importKind === "type"
    const reference = add(node, node.source.value, "import", typeOnly)
    for (const specifier of node.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") {
        bindings.set(specifier.local.name, reference)
        continue
      }
      const name = specifier.type === "ImportDefaultSpecifier"
        ? "default"
        : exportedName(specifier.imported)
      reference.names.push({ name, typeOnly: typeOnly || specifier.importKind === "type", line: lineOf(specifier) })
      if (name === "default") bindings.set(specifier.local.name, reference)
    }
    if (includeReferences) {
      for (const name of reference.names) {
        if (!name.typeOnly) {
          calls.push({ callee: `${node.source.value}.${name.name}`, line: name.line, reference: true })
        }
      }
    }
  }

  const addImportEquals = (node: EsNode): void => {
    const reference = add(node, esString(node.moduleReference.expression)!, "import-equals", node.importKind === "type")
    bindings.set(node.id.name, reference)
  }

  const isRequireImport = (node: EsNode): boolean =>
    node.type === "TSImportEqualsDeclaration" &&
    node.moduleReference.type === "TSExternalModuleReference" &&
    esString(node.moduleReference.expression) !== undefined

  // Top-level imports first, so a member read above its import still binds.
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") addImport(statement)
    else if (isRequireImport(statement)) addImportEquals(statement)
    else continue
    declared.add(statement)
  }

  const destructuring = (node: EsNode): { pattern: EsNode; value: EsNode } | undefined => {
    if (node.type === "VariableDeclarator" && node.init != null && node.id.type === "ObjectPattern") {
      return { pattern: node.id, value: node.init }
    }
    if (
      node.type === "AssignmentExpression" && node.operator === "=" &&
      (node.left.type === "ObjectPattern" || node.left.type === "ObjectExpression")
    ) {
      return { pattern: node.left, value: node.right }
    }
    return undefined
  }

  /** The names an object pattern takes; keepKnown retains known properties beside rest or computed keys. */
  const patternNames = (pattern: EsNode, keepKnown = false): Array<ReferencedName> | undefined => {
    const names: Array<ReferencedName> = []
    for (const property of pattern.properties) {
      const key = property.key
      const name = property.type !== "Property"
        ? undefined
        : property.computed
        ? esString(key)
        : key.type === "Identifier"
        ? key.name
        : String(key.value)
      if (name === undefined) {
        if (keepKnown) continue
        return undefined
      }
      names.push({ name, typeOnly: false, line: lineOf(property) })
    }
    return names
  }

  /** `analyzeTypeScript`'s `taken`: the names a member read, a string key or a destructuring takes from a module value. */
  const taken = (value: EsNode): Array<ReferencedName> | undefined => {
    // Module bindings are identifier children, never the program root.
    const parent = parents.get(value)!
    if (parent.node.type === "MemberExpression" && parent.key === "object") {
      const name = parent.node.computed ? esString(parent.node.property) : parent.node.property.name
      return name === undefined ? undefined : [{ name, typeOnly: false, line: lineOf(parent.node) }]
    }
    const source = destructuring(parent.node)
    if (source?.value !== value) return undefined
    if (
      parent.node.type === "AssignmentExpression" &&
      parents.get(outermost(parent.node))?.node.type !== "ExpressionStatement"
    ) return undefined
    return patternNames(source.pattern)
  }

  const outermost = (node: EsNode): EsNode => {
    const parent = parents.get(node)?.node
    return parent !== undefined && esWrappers.includes(parent.type) ? outermost(parent) : node
  }

  const isObjectPattern = (node: EsNode): boolean => {
    const parent = parents.get(node)
    return node.type === "ObjectPattern" || (parent !== undefined && destructuring(parent.node)?.pattern === node)
  }

  /** Whether an identifier declares a parameter or a destructured name, whose value the source does not state. */
  const isPatternBinding = (node: EsNode): boolean => {
    const { node: parent, key } = parents.get(node)!
    return key === "params" || parent.type === "ArrayPattern" || parent.type === "RestElement" ||
      (parent.type === "AssignmentPattern" && key === "left") ||
      (parent.type === "Property" && key === "value" && isObjectPattern(parents.get(parent)!.node))
  }

  /** `analyzeTypeScript`'s `isReference`, from the key that holds the identifier. */
  const isReference = (node: EsNode): boolean => {
    const { node: parent, key } = parents.get(node)!
    switch (parent.type) {
      case "MemberExpression":
        return key === "object" || parent.computed
      case "TSQualifiedName":
        return key === "left"
      case "Property":
        return (parent.computed && key === "key") || (key === "value" && !isObjectPattern(parents.get(parent)!.node))
      case "SpreadElement":
        return !isObjectPattern(parents.get(parent)!.node)
      case "ExportSpecifier":
        return key === "local" && (parents.get(parent)?.node.source ?? null) === null
      case "TSTypeReference":
      case "TSTypeQuery":
      case "TSImportType":
      case "ArrayPattern":
      case "RestElement":
        return false
      case "AssignmentPattern":
        return key === "right"
    }
    return !["id", "params", "label", "key", "name", "local", "imported", "exported", "meta", "property"].includes(
      key
    ) ||
      (key === "key" && parent.computed === true)
  }

  /** `analyzeTypeScript`'s `use`. */
  const use = (node: EsNode, reference: OpenReference): void => {
    if (!isReference(node)) return
    const binding: string = node.name
    const parent = parents.get(node)!.node
    const typeOnly = parent.type === "ExportSpecifier" &&
      (parent.exportKind === "type" || parents.get(parent)?.node.exportKind === "type")
    if (parent.type === "TSQualifiedName") {
      reference.members.push({ name: parent.right.name, binding, typeOnly: true, line: lineOf(parent) })
      return
    }
    const names = taken(outermost(node))
    if (names === undefined) reference.unnamed.push({ binding, typeOnly, line: lineOf(node) })
    else reference.members.push(...names.map((name) => ({ ...name, binding })))
  }

  const visit = (node: EsNode): void => {
    if (includeReferences) {
      if (node.type === "MemberExpression") {
        const parent = parents.get(outermost(node))!
        const called = parent.node.type === "CallExpression" && parent.key === "callee"
        const callee = esCallee(node)
        if (!called && callee !== undefined) calls.push({ callee, line: lineOf(node), reference: true })
      } else {
        const source = destructuring(node)
        if (source !== undefined) {
          for (const name of patternNames(source.pattern, true)!) {
            calls.push({ callee: `${esReceiver(source.value)}.${name.name}`, line: name.line, reference: true })
          }
        }
      }
    }
    if (declared.has(node)) return
    if (node.type === "ImportDeclaration") {
      addImport(node)
    } else if (isRequireImport(node)) {
      addImportEquals(node)
    } else if (
      node.type === "ExportNamedDeclaration" && node.source?.type === "Literal" && typeof node.source.value === "string"
    ) {
      const typeOnly = node.exportKind === "type"
      const names = node.specifiers.map((specifier) => ({
        name: exportedName(specifier.local),
        typeOnly: typeOnly || specifier.exportKind === "type",
        line: lineOf(specifier)
      }))
      add(node, node.source.value, "export", typeOnly, names)
    } else if (
      node.type === "ExportAllDeclaration" && node.source?.type === "Literal" && typeof node.source.value === "string"
    ) {
      const typeOnly = node.exportKind === "type"
      add(node, node.source.value, "export", typeOnly).unnamed.push({ typeOnly, line: lineOf(node) })
    } else if (node.type === "TSImportType") {
      let qualifier = node.qualifier
      while (qualifier?.type === "TSQualifiedName") qualifier = qualifier.left
      add(
        node,
        esString(node.source)!,
        "import-type",
        true,
        qualifier ? [{ name: qualifier.name, typeOnly: true, line: lineOf(node) }] : []
      )
    } else if (node.type === "ImportExpression") {
      load(node, "dynamic-import", node.source!)
    } else if ((node.type === "CallExpression" || node.type === "NewExpression") && !isSynthesized(node)) {
      const callee = esCallee(node.callee)
      const inner = esUnwrap(node.callee)
      const first = node.arguments[0]
      if (
        (callee !== undefined && isLoader(callee)) ||
        (inner.type === "CallExpression" && !isSynthesized(inner) && isCreateRequire(esCallee(inner.callee)))
      ) load(node, "require", first)
      else if (inner.type === "Identifier") load(node, "require", first, inner.name)
      if (callee !== undefined && node.type === "CallExpression") {
        calls.push({
          callee,
          line: lineOf(node),
          ...(includeArguments ? { arguments: node.arguments.map(esArgument) } : {})
        })
      }
    } else if (node.type === "VariableDeclarator" && node.id.type === "Identifier") {
      const value = node.init == null ? undefined : esUnwrap(node.init)
      if (value?.type === "CallExpression" && isCreateRequire(esCallee(value.callee))) declareLoader(node.id.name)
      declareValue(node.id.name, parents.get(node)?.node.kind === "const" ? value : undefined)
    } else if (node.type === "Identifier" && parents.has(node)) {
      if (isPatternBinding(node)) declareValue(node.name, undefined)
      if (includeReferences && isReference(node)) {
        const parent = parents.get(outermost(node))!
        const called = parent.node.type === "CallExpression" && parent.key === "callee"
        if (!called) calls.push({ callee: node.name, line: lineOf(node), reference: true })
      }
      const reference = bindings.get(node.name)
      if (reference !== undefined) use(node, reference)
    }
    for (const [key, child] of esChildren(node)) {
      parents.set(child, { node, key })
      visit(child)
    }
  }
  program.body.forEach(visit)
  return finish()
}
