/**
 * One parse of a source file's module references and calls.
 *
 * The `ImportRules` macro and the repository dependency-boundary gate
 * (`contracts/check-dependency-boundaries.mjs`) both read imports, so both read
 * them here: `internal/TypeScriptImports.ts` with the TypeScript compiler API,
 * and `internal/VibeImports.ts` with VibeLang's parser. Nothing scans source
 * text with a regular expression: a string or a comment that mentions an
 * import is not one.
 *
 * Node loads this module directly through type stripping, so it uses only
 * erasable TypeScript.
 *
 * @since 0.1.0
 */

import { analyzeTypeScript } from "./internal/TypeScriptImports.ts"
import { analyzeVibe } from "./internal/VibeImports.ts"

/**
 * How a source names a module.
 *
 * `import` and `export` are declarations with a `from` clause (and
 * `import "x"`); `import-equals` is `import x = require("x")`;
 * `dynamic-import` is `import("x")`, with or without import attributes;
 * `require` is a call or constructor that loads the module its first argument names:
 * `require("x")`, a member named `require` or `getBuiltinModule`
 * (`module.require("x")`, `process.getBuiltinModule("node:fs")`), or the
 * function `createRequire` returns, called directly
 * (`createRequire(import.meta.url)("x")`) or through a variable it
 * initializes; `import-type` is an `import("x")` type.
 *
 * @category models
 * @since 0.1.0
 */
export type ReferenceForm = "import" | "export" | "import-equals" | "dynamic-import" | "require" | "import-type"

/**
 * One name a source takes from a module.
 *
 * @category models
 * @since 0.1.0
 */
export interface ReferencedName {
  /** The name the module exports: `useState` for `import { useState as s }`, `default` for a default import. */
  readonly name: string
  /** Whether only a type is taken: `import type`, `export type`, a `type` modifier, or an `import()` type. */
  readonly typeOnly: boolean
  /** The 1-based line it appears on. */
  readonly line: number
}

/**
 * A name read through a namespace or default import binding: `React.useState`
 * from `import * as React from "react"`, or the qualified type `X.Y`.
 *
 * @category models
 * @since 0.1.0
 */
export interface MemberName extends ReferencedName {
  /** The local binding the name is read through, `React` above. */
  readonly binding: string
}

/**
 * A place a source takes a module's exports without naming the ones it uses,
 * so a rule about names cannot tell which it takes: `export *` and
 * `export * as x`; any `import()` or `require()`; and a
 * namespace or default binding used other than for a member read, a string
 * key or a destructuring, as in `f(React)`, `React[key]` or `export { React }`.
 *
 * @category models
 * @since 0.1.0
 */
export interface UnnamedUse {
  /** The namespace or default binding used, `React` above; absent for `export *`, `import()` and `require()`. */
  readonly binding?: string
  /** Whether only types are taken: `export type *` or `export type { Namespace }`. */
  readonly typeOnly: boolean
  /** The 1-based line it appears on. */
  readonly line: number
}

/**
 * One place a source names a module.
 *
 * @category models
 * @since 0.1.0
 */
export interface ModuleReference {
  readonly specifier: string
  readonly form: ReferenceForm
  /** The 1-based line of the declaration, call or type. */
  readonly line: number
  /**
   * Whether nothing of the module loads at runtime: `import type`,
   * `export type`, `import type x = require("x")`, or an `import()` type.
   * A declaration whose every named element carries its own `type` modifier
   * is not type-only here, because `verbatimModuleSyntax` keeps it as a
   * side-effect import.
   */
  readonly typeOnly: boolean
  /** Names imported or re-exported by name, and an `import()` type's qualifier. */
  readonly names: ReadonlyArray<ReferencedName>
  /**
   * Names read through this declaration's namespace or default binding:
   * `React.useState`, `React["useState"]`, `const { useState } = React`.
   */
  readonly members: ReadonlyArray<MemberName>
  /** Every place the source takes this module's exports without naming them. */
  readonly unnamed: ReadonlyArray<UnnamedUse>
}

/**
 * One call whose callee is a name or ends in a member name, or an optional function reference.
 *
 * @category models
 * @since 0.1.0
 */
export interface Call {
  /**
   * The callee as dotted names, with parentheses, type assertions, non-null
   * assertions and optional chaining removed: `Model.stream` for
   * `Model.stream(request)`, `this.client.send` for `this.client!.send()`.
   *
   * A string key reads as a member, so `page["route"]()` is `page.route`; a
   * key that is not an identifier keeps its brackets, as in
   * `headers["content-type"]`. A receiver that is a call ends in `()`, as in
   * `page.context().route`, and any other receiver, such as an `await` or a
   * computed key, reads as `(…)`, as in `(…).route`. A call whose callee does
   * not end in a name, such as `f()()` or `x[name]()`, is not recorded.
   */
  readonly callee: string
  readonly line: number
  /** Present for a function value taken without a call when reference analysis is enabled. */
  readonly reference?: true
  /**
   * The call's arguments as text, when argument analysis is enabled: a string
   * keeps its quotes, a name reads as a callee does, and anything else reads
   * as `(…)`. `vi.spyOn(Date, "now")` has `Date` and `"now"`.
   */
  readonly arguments?: ReadonlyArray<string>
}

/**
 * Everything {@link analyze} reads from one source.
 *
 * @category models
 * @since 0.1.0
 */
export interface Analysis {
  /** Every module reference, in source order. */
  readonly references: ReadonlyArray<ModuleReference>
  /**
   * Every call whose callee is a name or ends in a member name, outermost
   * first, in source order. With reference analysis enabled, also function
   * values marked by `reference`; named imports precede the source walk.
   */
  readonly calls: ReadonlyArray<Call>
}

/**
 * Reads one source's module references and calls.
 *
 * `file` names the source for its language: `.tsx` and `.jsx` parse with
 * JSX, `.ts`, `.mts` and `.cts` as TypeScript, VibeLang's `.vibe` with
 * VibeLang's own parser, anything else as JavaScript.
 *
 * With `includeReferences`, also records identifier and member reads, destructured properties
 * and value imports as function references. A named import uses
 * `<module>.<export>` so an alias retains its exported name.
 *
 * With `includeArguments`, each call also carries its arguments as text.
 *
 * An `import()` or a `require()` is recorded when its module is known without
 * running the source: a string, or strings joined with `+` or a template,
 * where any part may be a `const` of the same file that is one. Any other
 * module, such as `import(pathToFileURL(path).href)` or a parameter, is not
 * recorded, so no rule that reads this analysis sees it.
 *
 * A TypeScript syntax error does not throw; the parser recovers and the rest
 * is read. A `.vibe` syntax error throws, because no parser can read past it.
 *
 * A member is recorded only through a binding a top-level import declares,
 * and shadowing is not tracked: a local variable with the binding's name
 * reads as the binding. A use the walk cannot name, such as a binding passed
 * to a function, is recorded in {@link ModuleReference.unnamed}, so a rule
 * about names can refuse what it cannot see.
 *
 * @category analysis
 * @since 0.1.0
 */
export const analyze = (
  file: string,
  text: string,
  includeReferences = false,
  includeArguments = false
): Analysis =>
  (file.endsWith(".vibe") ? analyzeVibe : analyzeTypeScript)(file, text, includeReferences, includeArguments)

/**
 * The distinct module specifiers of an {@link Analysis}, sorted.
 *
 * @category analysis
 * @since 0.1.0
 */
export const specifiers = (analysis: Analysis): ReadonlyArray<string> =>
  [...new Set(analysis.references.map((reference) => reference.specifier))].sort()
