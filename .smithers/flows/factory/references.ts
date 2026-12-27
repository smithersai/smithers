import { parse } from "@babel/parser"
import { analyze, Visitor } from "@typescript-eslint/scope-manager"
import type { TSESTree as Tree } from "@typescript-eslint/types"

function literal(node: Tree.Node | undefined) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value.cooked
  return undefined
}

function meta(node: Tree.Node | undefined, name: string) {
  return node?.type === "MemberExpression" && !node.computed && node.property.name === name &&
    node.object.type === "MetaProperty" && node.object.meta.name === "import" && node.object.property.name === "meta"
}

/** Resolve each use, so neither a renamed import nor a shadowing parameter changes what counts as a path read. */
function bindings(program: Tree.Program) {
  const names = new Map<Tree.Node, string>()
  const { scopes } = analyze(program, { sourceType: "module", lib: [] })
  for (const scope of scopes) {
    for (const { identifier, resolved } of scope.references) {
      if (!resolved) continue
      const def = resolved.defs[0]
      names.set(identifier, "")
      if (def?.type !== "ImportBinding" || def.parent.type !== "ImportDeclaration") continue
      const module = def.parent.source.value.replace(/^node:/, "")
      if ((module !== "url" && module !== "path") || def.parent.importKind === "type") continue
      const specifier = def.node
      if (specifier.type === "ImportSpecifier") {
        if (specifier.importKind === "type") continue
        const imported = specifier.imported
        names.set(identifier, module + "." + (imported.type === "Identifier" ? imported.name : imported.value))
      } else names.set(identifier, module)
    }
  }
  return (callee: Tree.Node, module: string, name: string) => {
    if (callee.type === "Identifier") {
      const binding = names.get(callee)
      return binding === undefined ? callee.name === name : binding === module + "." + name
    }
    return callee.type === "MemberExpression" && !callee.computed && callee.property.name === name &&
      names.get(callee.object) === module
  }
}

/** Parse the pinned source as data. Type-only imports count as build inputs. */
export function specifiers(path: string, source: string): Array<string> {
  const paths: Array<string> = []
  const add = (value: string | null | undefined, asset = false) => {
    if (!value || value.startsWith("/") || !/^[\w.@/-]+$/.test(value)) return
    if (asset || value.startsWith("./") || value.startsWith("../")) paths.push(value)
  }
  try {
    // Babel's estree plugin emits ESTree nodes but its declarations always describe the default Babel AST.
    const program = parse(source, {
      sourceType: "module",
      ranges: true,
      plugins: ["estree", "typescript", ...(/\.[jt]sx$/.test(path) ? ["jsx" as const] : [])]
    }).program as unknown as Tree.Program
    const matches = bindings(program)
    class Reads extends Visitor {
      override visit(node: Tree.Node | null | undefined) {
        if (!node) return
        switch (node.type) {
          case "ImportDeclaration":
          case "ExportAllDeclaration":
          case "ExportNamedDeclaration":
          case "ImportExpression":
            add(literal(node.source ?? undefined))
            break
          case "TSImportType": {
            // Babel 7 uses "argument" where current TS-ESTree uses "source".
            const { source, argument } = node as { source?: Tree.Node; argument?: Tree.Node }
            add(literal(source ?? argument))
            break
          }
          case "TSExternalModuleReference":
            add(literal(node.expression))
            break
          case "NewExpression":
            if (matches(node.callee, "url", "URL") && meta(node.arguments[1], "url")) {
              add(literal(node.arguments[0]), true)
            }
            break
          case "CallExpression":
            if (matches(node.callee, "path", "join") && meta(node.arguments[0], "dirname")) {
              const parts = node.arguments.slice(1).map(literal)
              if (parts.every((part) => typeof part === "string")) add(parts.join("/"), true)
            }
        }
        this.visitChildren(node)
      }
    }
    new Reads({}).visit(program)
  } catch (cause) {
    // Do not copy source text from the parser's diagnostic into a run record.
    const loc = cause instanceof SyntaxError && "loc" in cause
      ? cause.loc as { line: number; column: number }
      : undefined
    const at = loc ? ":" + loc.line + ":" + (loc.column + 1) : ""
    const hint = path.endsWith(".vibe") ? ". Factory reads only TypeScript-compatible VibeLang syntax" : ""
    throw new Error("Cannot parse references in " + path + at + hint)
  }
  return paths
}
