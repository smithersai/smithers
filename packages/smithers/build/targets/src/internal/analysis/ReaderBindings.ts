/**
 * Static bindings for small file-reading helpers, using the analyzer's tokens.
 *
 * @since 1.0.0
 */

import type { SyntaxToken } from "./Lexer.ts"

/**
 * Track top-level helpers such as `const read = rel => fs.readFileSync(path.join(base, rel))`.
 * The underlying dynamic read stays open for deterministic impact analysis.
 *
 * @private
 * @since 1.0.0
 */
export const moduleReaders = (
  tokens: ReadonlyArray<SyntaxToken>,
  modulePath: (tokens: ReadonlyArray<SyntaxToken>, at: number) => string | undefined
) => {
  const roots = new Map([["__dirname", "."]])
  const helpers = new Map<string, string>()
  const bind = (at: number) => {
    const name = tokens[at + 1]
    if (name?.kind !== "ident" || tokens[at + 2]?.text !== "=") return
    let i = at + 3
    const root = tokens[i]?.text === "__dirname" ? "." : modulePath(tokens, i)
    if (root !== undefined) {
      roots.set(name.text, root)
      return
    }

    const wrapped = tokens[i]?.text === "("
    if (wrapped) i++
    const parameter = tokens[i++]
    if (parameter?.kind !== "ident" || (wrapped && tokens[i++]?.text !== ")") || tokens[i++]?.text !== "=>") return
    if (tokens[i + 1]?.text === ".") i += 2
    if (tokens[i]?.text !== "readFileSync" && tokens[i]?.text !== "readFile") return
    if (tokens[i + 1]?.text !== "(") return
    i += 2
    if (tokens[i + 1]?.text === ".") i += 2
    if (tokens[i]?.text !== "join" && tokens[i]?.text !== "resolve") return
    const base = roots.get(tokens[i + 2]?.text ?? "")
    if (
      base !== undefined && tokens[i + 1]?.text === "(" && tokens[i + 3]?.text === "," &&
      tokens[i + 4]?.text === parameter.text && tokens[i + 5]?.text === ")" &&
      (tokens[i + 6]?.text === ")" || tokens[i + 6]?.text === ",")
    ) {
      helpers.set(name.text, base)
    }
  }
  return { bind, helpers }
}
