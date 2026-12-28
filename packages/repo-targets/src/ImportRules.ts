/**
 * The import-rules macro: deterministic, model-free import and call rules a
 * package declares in its own PACKAGE.ts.
 *
 * A rule such as "no Effect in a `.tsx` component" is mechanical, so a lint
 * target holds it instead of a reviewer. A package lists its rules with a
 * `because` each, and the macro declares one target that checks them with the
 * TypeScript compiler API. See `ImportRulesCheck` for the rule kinds and what
 * each one sees.
 *
 * Rules that hold for every package, such as the ban on substitute durable
 * runtimes, are not declared here: the repository-wide dependency-boundary
 * gate (`contracts/check-dependency-boundaries.mjs`) enforces them, including
 * for packages with no PACKAGE.ts.
 *
 * @since 0.1.0
 */

import { Smithers } from "@smthrs/targets"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { repoRoot } from "../scripts/workspace-packages.mjs"
import type { ImportRule } from "./ImportRulesCheck.ts"
import { nestedDeclarations, sourceExtensions, validateRules } from "./ImportRulesCheck.ts"
import { importAnalysisModules } from "./internal/importAnalysisModules.ts"

/**
 * Options accepted by {@link ImportRules}.
 *
 * @category models
 * @since 0.1.0
 */
export interface Options {
  /**
   * The workspace-relative directory of the declaring package, for example
   * `apps/mvp`. Every rule's `files` glob resolves against it, and the check
   * runs in it.
   */
  readonly cwd: string
  /** The rules, in the order the report numbers them. */
  readonly rules: ReadonlyArray<ImportRule>
}

/**
 * The target {@link ImportRules} returns.
 *
 * @category models
 * @since 0.1.0
 */
export type ImportRulesTarget = ReturnType<typeof Smithers.NodeTest>

/** The program the target runs, which loads the modules listed in the target's `srcs`. */
const program = "//packages/repo-targets/scripts/import-rules.mjs"

/**
 * Declares one `test` target that fails when a source in the package breaks
 * one of `rules`.
 *
 * The rules are checked when the declaration is made: an empty list, an
 * unknown kind or key, a missing `because`, or a `files` glob that is not
 * package-relative throws a `TypeError` naming the rule. At execution, every
 * rule must cover at least one source; otherwise the target exits 2, naming
 * every empty rule's index, kind, patterns and reason. The target runs
 * `packages/repo-targets/scripts/import-rules.mjs` in `cwd` with the rules as
 * JSON, and keys on every source of the package and on the checking modules.
 * A directory in the package that declares targets of its own with a
 * `PACKAGE.ts`, and has no `package.json`, is still the package's to check, so
 * the target reads its sources through a file group. A green verdict is reused
 * only after a run confined to those inputs; the lockfile and the installed
 * parsers are part of the key. It prints one line per violation,
 * `- <cwd>/<file>:<line> <usage> (<kind>). <because>`, and exits 1; with none
 * it prints the rule and file counts and exits 0.
 *
 * It is a `test`-kind `NodeTest`, so `smithers-build test` and `ci` plan it.
 * A `lint`-kind `Shell.Diff` would copy the whole workspace into a scratch
 * directory on every check.
 *
 * @example
 * ```ts
 * import { ImportRules } from "@smthrs/repo-targets"
 * import type { ImportRule } from "@smthrs/repo-targets"
 *
 * const importRules: ReadonlyArray<ImportRule> = [{
 *   kind: "forbid",
 *   files: ["src/**\/*.tsx"],
 *   modules: ["effect", "effect/**"],
 *   because: "Components render; the machine runs Effect. See apps/mvp/AGENTS.md, \"State (flux)\"."
 * }]
 *
 * const imports = ImportRules({ cwd: "apps/mvp", rules: importRules })
 * ```
 *
 * @category macros
 * @since 0.1.0
 */
export const ImportRules = (options: Options): ImportRulesTarget => {
  const rules = validateRules(options.rules)
  const cwd = options.cwd
  if (cwd === "" || cwd.startsWith("/") || cwd.split("/").includes("..")) {
    throw new TypeError(`ImportRules cwd "${cwd}" must be a workspace-relative package directory`)
  }
  const everySource = `**/*{${sourceExtensions.join(",")}}`
  const directory = join(repoRoot, cwd)
  return Smithers.NodeTest({
    runner: Smithers.entrypoint(Smithers.file(program), [cwd, JSON.stringify(rules)]),
    srcs: [
      Smithers.glob(`//${cwd}/${everySource}`),
      Smithers.file(program),
      Smithers.file("//packages/repo-targets/src/ImportRulesCheck.ts"),
      ...importAnalysisModules
    ],
    cwd
  }).provide(
    ...(existsSync(directory) ? nestedDeclarations(directory) : []).map((nested) =>
      Smithers.Filegroup({ srcs: [Smithers.glob(everySource)], cwd: `${cwd}/${nested}` })
    )
  )
}
