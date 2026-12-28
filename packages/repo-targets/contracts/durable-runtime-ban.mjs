/**
 * The durable-runtime ban: "Everything is a durable flow" in the root
 * `AGENTS.md`, read off the imports of every source file.
 *
 * `check-dependency-boundaries.mjs` runs it. {@link banScopeFiles} says which
 * files it reads and {@link scanSource} which imports it bans.
 */
import { sep } from "node:path"

import { repoRoot, workspacePackages } from "../scripts/workspace-packages.mjs"
import { analyze, specifiers } from "../src/ImportAnalysis.ts"
import { collectSourceFiles, packageNameForSpecifier, repositoryPath } from "./dependency-boundary-files.mjs"

// Banned imports that are the input of the 0.x migrator, as `file -> import`.
// Each fixture is a user's legacy project that `smithers-migrate` reads and
// rewrites; none of it runs as Smithers code. The gate fails on a stale entry
// so the list only shrinks.
export const knownLegacyFixtureImports = new Set([
  ".smithers/flows/migrate-smithers-v1/test/fixtures/smithers-0x-hello/simple-workflow.jsx -> @ai-sdk/anthropic",
  ".smithers/flows/migrate-smithers-v1/test/fixtures/smithers-0x-hello/simple-workflow.jsx -> ai",
  "packages/smithers/migrate/test/fixtures/batch-issues/.smithers/workflows/batch-issues/agents.ts -> @ai-sdk/anthropic",
  "packages/smithers/migrate/test/fixtures/batch-issues/.smithers/workflows/batch-issues/agents.ts -> @ai-sdk/openai",
  "packages/smithers/migrate/test/fixtures/batch-issues/.smithers/workflows/batch-issues/agents.ts -> ai",
  "packages/smithers/migrate/test/fixtures/jsx-single/simple-workflow.jsx -> @ai-sdk/anthropic",
  "packages/smithers/migrate/test/fixtures/jsx-single/simple-workflow.jsx -> ai",
  "packages/smithers/migrate/test/fixtures/jsx-single/tests/_setup.ts -> ai",
  "packages/smithers/migrate/test/fixtures/persisted-db/simple-workflow.jsx -> @ai-sdk/anthropic",
  "packages/smithers/migrate/test/fixtures/persisted-db/simple-workflow.jsx -> ai"
])

// Dynamic loads of a module with a banned name that take only allowed ones, as
// `file -> import`. The ban refuses such a load whole, because the analysis
// does not follow what is read off a promise; each entry is one a person read.
// The gate fails on a stale entry so the list only shrinks.
export const knownDynamicLoads = new Set([
  // Takes `DurableObject`. The app project this workerd host compiles in has no
  // Cloudflare types, so it loads the module by a name in a constant.
  "apps/vibelang/test/workerd/sandbox-probe.vibe -> cloudflare:workers"
])

/**
 * The end of every banned-import message: why, and where the rule lives.
 */
export const durableFlowRule = "every action, model calls included, runs as an @smthrs/flow step. " +
  "See \"Everything is a durable flow\" in AGENTS.md at the repository root."

/**
 * Packages that are another durable runtime or model SDK, by npm name. A
 * trailing `/` names a scope or a package's subpaths.
 */
const bannedPackages = [
  { names: ["ai", "@ai-sdk/"], runtime: "the Vercel AI SDK" },
  { names: ["@temporalio/", "temporalio"], runtime: "Temporal" },
  { names: ["inngest", "@inngest/"], runtime: "Inngest" },
  { names: ["@trigger.dev/"], runtime: "Trigger.dev" },
  { names: ["langchain", "@langchain/"], runtime: "LangChain" },
  { names: ["@mastra/", "mastra"], runtime: "Mastra" }
]

/**
 * Modules whose Workflow exports are Cloudflare Workflows. `whole` bans every
 * import of the module; otherwise an imported or accessed name is banned when
 * `names` matches it.
 */
const workflowModules = [
  { matches: (specifier) => specifier === "cloudflare:workflows", whole: true, runtime: "Cloudflare Workflows" },
  { matches: (specifier) => specifier === "cloudflare:workers", names: /^Workflow/, runtime: "Cloudflare Workflows" },
  {
    matches: (specifier) => /^@alchemy\.run\/cloudflare\/Workflows(?:\/|$)/.test(specifier),
    whole: true,
    runtime: "Cloudflare Workflows through Alchemy"
  },
  {
    matches: (specifier) => /^@alchemy\.run\/cloudflare(?:\/|$)/.test(specifier),
    // `task`, `sleep`, `sleepUntil` and `waitForEvent` are Alchemy's workflow
    // step functions, which `@alchemy.run/cloudflare` re-exports at its root.
    names: /Workflow|^(?:task|sleep|sleepUntil|waitForEvent)$/,
    runtime: "Cloudflare Workflows through Alchemy"
  }
]

/**
 * The runtime a specifier imports when the durable-flow rule bans the whole
 * module, or null.
 *
 * @param {string} specifier
 * @returns {string | null}
 */
export function bannedRuntimeForSpecifier(specifier) {
  const name = packageNameForSpecifier(specifier)
  if (name !== null) {
    for (const { names, runtime } of bannedPackages) {
      if (names.some((banned) => banned.endsWith("/") ? name.startsWith(banned) : name === banned)) return runtime
    }
  }
  return workflowModules.find((module) => module.whole && module.matches(specifier))?.runtime ?? null
}

/**
 * The runtime a name imported from, or read off, `specifier` belongs to when
 * the durable-flow rule bans it, or null.
 *
 * @param {string} specifier
 * @param {string} name
 * @returns {string | null}
 */
function bannedRuntimeForName(specifier, name) {
  return workflowModules.find((module) => module.names?.test(name) && module.matches(specifier))?.runtime ?? null
}

/**
 * The runtime whose names the durable-flow rule bans from `specifier`, or
 * null. A use that takes the module's exports without naming them could take
 * a banned one, so it is banned too.
 *
 * @param {string} specifier
 * @returns {string | null}
 */
function bannedRuntimeForUnnamed(specifier) {
  return workflowModules.find((module) => module.names !== undefined && module.matches(specifier))?.runtime ?? null
}

/** @typedef {{ file: string; line: number; specifier: string; name?: string; usage: string; runtime: string }} BannedImport */

/**
 * Reads one source file's imports, through the shared analysis
 * (`src/ImportAnalysis.ts`): every module specifier it names, and every
 * import the durable-flow rule bans.
 *
 * Banned are another durable runtime's or model SDK's package in any import
 * form (static, type-only, re-export, `import()`, `require()`, an `import()`
 * type); every import of `cloudflare:workflows` and
 * `@alchemy.run/cloudflare/Workflows`; and a `Workflow*` name imported from
 * `cloudflare:workers`, or one imported from or read off `@alchemy.run/cloudflare`
 * (with Alchemy's workflow step functions `task`, `sleep`, `sleepUntil` and
 * `waitForEvent`), whether named in the import, accessed on a namespace or
 * default import, read with a string key or destructured off one, or used as
 * a qualified type. A dynamic `import()` or `require()` of a module with a
 * banned name is banned whole, as is any use whose names cannot be checked:
 * `export *`, or a namespace or default binding
 * passed on, indexed or spread. A string or comment that merely mentions one
 * is not an import.
 *
 * @param {string} file Repo-relative path, used for the script kind and in each result.
 * @param {string} text The file's source.
 * @returns {{ specifiers: readonly string[]; banned: BannedImport[] }}
 */
export function scanSource(file, text) {
  const analysis = analyze(file, text)
  /** @type {BannedImport[]} */
  const banned = []
  for (const reference of analysis.references) {
    const { specifier } = reference
    const runtime = bannedRuntimeForSpecifier(specifier)
    if (runtime !== null) {
      banned.push({ file, line: reference.line, specifier, usage: `imports "${specifier}"`, runtime })
      continue
    }
    for (const { name, line } of reference.names) {
      const named = bannedRuntimeForName(specifier, name)
      if (named !== null) {
        banned.push({ file, line, specifier, name, usage: `imports ${name} from "${specifier}"`, runtime: named })
      }
    }
    for (const { name, binding, line } of reference.members) {
      const named = bannedRuntimeForName(specifier, name)
      if (named !== null) {
        banned.push({
          file,
          line,
          specifier,
          name,
          usage: `uses ${binding}.${name} from "${specifier}"`,
          runtime: named
        })
      }
    }
    const unnamedRuntime = bannedRuntimeForUnnamed(specifier)
    if (unnamedRuntime === null) continue
    for (const { binding, line } of reference.unnamed) {
      const usage = binding !== undefined
        ? `uses ${binding} from "${specifier}" without naming what it takes`
        : reference.form === "export"
        ? `re-exports every name of "${specifier}"`
        : `loads "${specifier}" without naming what it takes`
      banned.push({ file, line, specifier, usage, runtime: unnamedRuntime })
    }
  }
  return { specifiers: specifiers(analysis), banned: banned.sort((a, b) => a.line - b.line) }
}

/**
 * Splits banned imports into violations and the ones a known entry excuses,
 * and names every known entry that excused nothing.
 *
 * @param {Iterable<BannedImport>} found
 * @param {ReadonlySet<string>} known Entries spelled `file -> specifier`, the file repo-relative with `/`.
 * @returns {{ violations: BannedImport[]; stale: string[] }}
 */
export function partitionBannedImports(found, known) {
  /** @type {BannedImport[]} */
  const violations = []
  /** @type {Set<string>} */
  const seen = new Set()
  for (const entry of found) {
    const key = `${repositoryPath(entry.file)} -> ${entry.specifier}`
    if (known.has(key)) seen.add(key)
    else violations.push(entry)
  }
  return { violations, stale: [...known].filter((key) => !seen.has(key)) }
}

/**
 * One line of the gate's report for a banned import.
 *
 * @param {BannedImport} entry
 */
export function bannedImportMessage(entry) {
  return `- ${
    repositoryPath(entry.file)
  }:${entry.line} ${entry.usage} (${entry.runtime}), which is banned: ${durableFlowRule}`
}

/**
 * Every file the durable-flow ban reads, deduplicated across nested members.
 *
 * The ban covers every source file of every workspace member, not only the
 * source and publication trees the declaration rule reads, and not only `packages/` and `apps/`:
 * a Worker entry, a test, a script, an eval suite and the root flow workspaces
 * (`.smithers/flows`) run our code too. It also reads every `.smithers`
 * directory, the root one included, because that is where file flows live.
 *
 * @param {Iterable<string>} rootFiles The root workspace's own sources and build-graph declarations.
 * @returns {Set<string>}
 */
export function banScopeFiles(rootFiles) {
  const scope = new Set(rootFiles)
  for (const dir of [...workspacePackages(repoRoot).map((member) => member.dir), ".smithers"]) {
    /** @type {string[]} */
    const files = []
    collectSourceFiles(dir.split("/").join(sep), files, undefined, { ban: true })
    for (const file of files) scope.add(file)
  }
  return scope
}
