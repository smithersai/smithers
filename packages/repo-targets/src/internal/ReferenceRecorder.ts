/**
 * What {@link ../ImportAnalysis.ts} records of one source, whichever parser
 * read it.
 *
 * TypeScript and VibeLang have a syntax tree each, so each has a walk of its
 * own (`TypeScriptImports.ts`, `VibeImports.ts`). This module holds what the
 * two share: the references and calls found so far, which bindings name a
 * module, and which module a computed `import()` or `require()` loads.
 *
 * Node loads this module directly through type stripping, so it uses only
 * erasable TypeScript.
 *
 * @since 0.1.0
 */

import type { Analysis, Call, MemberName, ReferencedName, ReferenceForm, UnnamedUse } from "../ImportAnalysis.ts"

/**
 * A module reference whose names, members and unnamed uses are still being collected.
 *
 * @private
 * @since 1.0.0
 */
export interface OpenReference {
  readonly specifier: string
  readonly form: ReferenceForm
  readonly line: number
  readonly typeOnly: boolean
  readonly names: Array<ReferencedName>
  readonly members: Array<MemberName>
  readonly unnamed: Array<UnnamedUse>
}

/**
 * What an expression contributes to a string known without running the source:
 * its own text, a constant's name, or parts joined in order.
 *
 * @private
 * @since 1.0.0
 */
export type StaticText<Node> =
  | { readonly text: string }
  | { readonly constant: string }
  | { readonly parts: ReadonlyArray<Node | string> }

/**
 * How a walk reads its own tree.
 *
 * @private
 * @since 1.0.0
 */
export interface Tree<Node> {
  /** The offset a node starts at. */
  readonly start: (node: Node) => number
  /** The 1-based line a node starts on. */
  readonly lineOf: (node: Node) => number
  /** What an expression contributes to a string, or undefined when only running it can tell. */
  readonly staticText: (node: Node) => StaticText<Node> | undefined
}

/**
 * Collects one source's references and calls.
 *
 * @private
 * @since 1.0.0
 */
export interface Recorder<Node> {
  readonly calls: Array<Call>
  /** The namespace and default bindings a top-level import declares, by local name. */
  readonly bindings: Map<string, OpenReference>
  readonly add: (
    node: Node,
    specifier: string,
    form: ReferenceForm,
    typeOnly: boolean,
    names?: Array<ReferencedName>
  ) => OpenReference
  /**
   * Records a call that loads the module `argument` names. `loader` is the
   * variable the call goes through; the load counts only when that variable
   * holds a function `createRequire` returned.
   */
  readonly load: (node: Node, form: "dynamic-import" | "require", argument: Node | undefined, loader?: string) => void
  /** Names a variable `createRequire(...)` initializes. */
  readonly declareLoader: (name: string) => void
  /**
   * Records a declaration of `name`: its initializer when it is a `const`, or
   * undefined for a parameter, a `let` or a destructured binding. A name
   * declared twice stands for no single value, so it is never folded.
   */
  readonly declareValue: (name: string, initializer: Node | undefined) => void
  /** Everything recorded, once the walk is done. */
  readonly finish: () => Analysis
}

/**
 * Whether a callee, as the walks spell it, loads the module its call's first argument names.
 *
 * @private
 * @since 1.0.0
 */
export const isLoader = (callee: string): boolean =>
  callee === "require" || callee.endsWith(".require") || callee.endsWith(".getBuiltinModule")

/**
 * Whether a callee, as the walks spell it, is `createRequire`.
 *
 * @private
 * @since 1.0.0
 */
export const isCreateRequire = (callee: string | undefined): boolean =>
  callee === "createRequire" || (callee?.endsWith(".createRequire") ?? false)

/**
 * A string key as a member: `.route` for `["route"]`, `["content-type"]` for a key that is not an ASCII identifier.
 *
 * @private
 * @since 1.0.0
 */
export const keyText = (key: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`

/**
 * Starts recording one source.
 *
 * @private
 * @since 1.0.0
 */
export const recorder = <Node>(tree: Tree<Node>): Recorder<Node> => {
  const entries: Array<{ readonly position: number; readonly reference: OpenReference }> = []
  const calls: Array<Call> = []
  const bindings = new Map<string, OpenReference>()
  const loaders = new Set<string>()
  const values = new Map<string, Node | undefined>()
  /** Loads kept until every loader variable and constant is known. */
  const pending: Array<{
    readonly node: Node
    readonly form: "dynamic-import" | "require"
    readonly argument: Node
    readonly loader: string | undefined
  }> = []

  const add: Recorder<Node>["add"] = (node, specifier, form, typeOnly, names = []) => {
    const reference = { specifier, form, line: tree.lineOf(node), typeOnly, names, members: [], unnamed: [] }
    entries.push({ position: tree.start(node), reference })
    return reference
  }

  /** The string `node` always evaluates to, or undefined. `open` holds the constants being read, so a cycle ends. */
  const evaluate = (node: Node | string, open: ReadonlySet<string>): string | undefined => {
    if (typeof node === "string") return node
    const value = tree.staticText(node)
    if (value === undefined) return undefined
    if ("text" in value) return value.text
    if ("constant" in value) {
      const initializer = values.get(value.constant)
      return initializer === undefined || open.has(value.constant)
        ? undefined
        : evaluate(initializer, new Set([...open, value.constant]))
    }
    const parts = value.parts.map((part) => evaluate(part, open))
    return parts.includes(undefined) ? undefined : parts.join("")
  }

  return {
    calls,
    bindings,
    add,
    load: (node, form, argument, loader) => {
      if (argument !== undefined && tree.staticText(argument) !== undefined) pending.push({ node, form, argument, loader })
    },
    declareLoader: (name) => void loaders.add(name),
    declareValue: (name, initializer) => void values.set(name, values.has(name) ? undefined : initializer),
    finish: () => {
      for (const { argument, form, loader, node } of pending) {
        if (loader !== undefined && !loaders.has(loader)) continue
        const specifier = evaluate(argument, new Set())
        if (specifier === undefined) continue
        // A dynamic load can expose any export, including through a default value or a later alias.
        const reference = add(node, specifier, form, false)
        reference.unnamed.push({ typeOnly: false, line: reference.line })
      }
      return {
        references: entries.sort((a, b) => a.position - b.position).map((entry) => entry.reference),
        calls
      }
    }
  }
}
