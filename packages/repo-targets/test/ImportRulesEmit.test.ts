import ts from "typescript"
import { describe, expect, it } from "vitest"
import { check, type ImportRule } from "../src/ImportRulesCheck.ts"

const because = "Use the public package API."
const modules = ["@lib/tools/internal"]
const rules: ReadonlyArray<ImportRule> = [
  { kind: "forbid", modules, because },
  { kind: "forbid", modules, allowTypeOnly: true, because },
  { kind: "rootImportsOnly", packages: ["@lib/*"], allowTypeOnly: true, because },
  { kind: "forbidNames", modules, names: ["Alpha", "Gamma", "LocalBeta"], allowTypeOnly: true, because },
  { kind: "forbidCalls", callees: ["*.Alpha", "*.Gamma", "*.LocalBeta"], includeReferences: true, because }
]

// Use the compiler's JavaScript output as the oracle. An empty list still loads
// the module, whereas an erased declaration leaves only a local export {}.
const emittedNames = (text: string): ReadonlyArray<string> | undefined => {
  const result = ts.transpileModule(text, {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      verbatimModuleSyntax: true
    },
    reportDiagnostics: true
  })
  expect(result.diagnostics, text).toEqual([])
  const js = ts.createSourceFile("fixture.js", result.outputText, ts.ScriptTarget.ESNext)
  expect(js.statements, text).toHaveLength(1)
  const [statement] = js.statements
  if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier) return undefined
  const bindings = ts.isImportDeclaration(statement)
    ? statement.importClause?.namedBindings
    : ts.isExportDeclaration(statement)
    ? statement.exportClause
    : undefined
  if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
    throw new Error(`Unexpected emit for ${text}: ${result.outputText}`)
  }
  return bindings.elements.map((element) => (element.propertyName ?? element.name).text)
}

const spellings = (name: string, typeOnly: boolean) => {
  const plain = [`${name},`, `${name} as Local${name},`]
  return ["", ...plain, ...(typeOnly ? [] : plain.map((entry) => `type ${entry}`))]
}

// Keep each name on its own fixed line, even when an earlier slot is empty.
const declarations = (form: string) => {
  const cases = new Set<string>()
  for (const typeOnly of [false, true]) {
    const keyword = typeOnly ? `${form} type` : form
    for (const alpha of spellings("Alpha", typeOnly)) {
      for (const beta of spellings("Beta", typeOnly)) {
        for (const gamma of spellings("Gamma", typeOnly)) {
          cases.add([`${keyword} {`, alpha, beta, gamma, "} from \"@lib/tools/internal\""].join("\n"))
        }
      }
    }
  }
  return cases
}

const diagnostics = (rules: ReadonlyArray<ImportRule>, text: string) =>
  check(rules, [{ path: "src/entry.ts", text }]).map(({ line, rule, usage }) => `${line}:${rule} ${usage}`)

describe("import rules and verbatim module emit", () => {
  it.each(["import", "export"])("matches the emitted module and names for each %s clause", (form) => {
    const verb = form === "import" ? "imports" : "re-exports"
    const cases = declarations(form)
    // Each slot is absent, plain or aliased. Only ordinary clauses also permit inline types.
    expect(cases.size).toBe(5 ** 3 + 3 ** 3)
    for (const text of cases) {
      const names = emittedNames(text)
      // The strict rule sees the original declaration even when it vanishes at runtime.
      const expected = [`1:0 ${verb} "@lib/tools/internal"`]
      if (names !== undefined) {
        expected.push(
          `1:1 ${verb} "@lib/tools/internal"`,
          `1:2 ${verb} "@lib/tools/internal", not the root "@lib/tools"`
        )
        // Rules apply to the original name, so Beta as LocalBeta is allowed.
        for (const [name, line] of [["Alpha", 2], ["Gamma", 4]] as const) {
          if (!names.includes(name)) continue
          expected.push(`${line}:3 ${verb} ${name} from "@lib/tools/internal"`)
          if (form === "import") expected.push(`${line}:4 references @lib/tools/internal.${name}`)
        }
      }
      expect(diagnostics(rules, text), text).toEqual(expected)
    }
  })

  it("keeps stricter rules and call-only rules independent when they share a source", () => {
    const text = [
      "import { type Alpha as A, Gamma as G } from \"@lib/tools/internal\"",
      "const callback = service.Gamma",
      "service.Gamma()"
    ].join("\n")
    const mixed: ReadonlyArray<ImportRule> = [
      { kind: "forbidCalls", callees: ["*.Gamma"], because },
      { kind: "forbidNames", modules, names: ["Alpha", "Gamma"], because },
      ...rules
    ]
    expect(diagnostics(mixed, text)).toEqual([
      "1:1 imports Alpha from \"@lib/tools/internal\"",
      "1:1 imports Gamma from \"@lib/tools/internal\"",
      "1:2 imports \"@lib/tools/internal\"",
      "1:3 imports \"@lib/tools/internal\"",
      "1:4 imports \"@lib/tools/internal\", not the root \"@lib/tools\"",
      "1:5 imports Gamma from \"@lib/tools/internal\"",
      "1:6 references @lib/tools/internal.Gamma",
      "2:6 references service.Gamma",
      "3:0 calls service.Gamma",
      "3:6 calls service.Gamma"
    ])
  })
})
