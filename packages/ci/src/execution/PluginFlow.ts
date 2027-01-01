/**
 * Agent-managed capability composition over an allowlisted, version-pinned
 * plugin registry.
 *
 * The agent sees a redacted brief (manifest paths and kinds, command digests,
 * and the digest and length of each repository note), so text from the
 * repository is data and never reaches it as an instruction. It answers with
 * one bounded JSON proposal naming registered plugins, scopes, option digests
 * and expected fact kinds; it can name no command and grant nothing. A
 * proposal that is malformed, names an unregistered or tampered plugin, asks
 * for more than its plugin declares, fails its shadow run against the original
 * commands, or never arrives leaves the deterministic baseline in force: every
 * original command as one coarse unit.
 *
 * @since 1.0.0
 */

import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { Answer, Demand } from "../chain/index.ts"
import { answer, canonicalDigest, compareText, decodeStrict, sortedUnique } from "../chain/index.ts"

/**
 * The kinds of fact a plugin may report.
 *
 * @category schemas
 * @since 1.0.0
 */
export const FactKind = Schema.Literals([
  "units",
  "module_graph",
  "test_ids",
  "crate_graph",
  "package_graph",
  "build_closure",
  "artifacts",
  "coarse_command"
])

/**
 * The decoded {@link FactKind}.
 *
 * @category models
 * @since 1.0.0
 */
export type FactKind = typeof FactKind.Type

/**
 * What a plugin may do. Nothing here writes the repository, reaches the network or reads a secret.
 *
 * @category schemas
 * @since 1.0.0
 */
export const PluginCapability = Schema.Literals(["read_tree", "static_analysis", "run_units", "observe_reads"])

/**
 * The decoded {@link PluginCapability}.
 *
 * @category models
 * @since 1.0.0
 */
export type PluginCapability = typeof PluginCapability.Type

/**
 * One registered plugin: its pinned version, what it may do and report, and the manifest files that detect it.
 *
 * @category models
 * @since 1.0.0
 */
export interface PluginManifest {
  readonly id: string
  readonly version: string
  readonly capabilities: ReadonlyArray<PluginCapability>
  readonly factKinds: ReadonlyArray<FactKind>
  readonly manifests: ReadonlyArray<string>
}

const manifest = (
  id: string,
  factKinds: ReadonlyArray<FactKind>,
  manifests: ReadonlyArray<string>,
  capabilities: ReadonlyArray<PluginCapability> = ["read_tree", "static_analysis", "run_units", "observe_reads"]
): PluginManifest => ({ id, version: "1.0.0", capabilities, factKinds, manifests })

/**
 * The allowlist: every plugin the tool belt can compose, pinned to one version.
 *
 * @category constants
 * @since 1.0.0
 */
export const MANIFESTS: ReadonlyArray<PluginManifest> = [
  manifest("ts-loose-lsp", ["units", "module_graph"], ["tsconfig.json"]),
  manifest("vitest-units", ["units", "test_ids"], ["vitest.config.ts", "vitest.config.mts", "vitest.config.js"]),
  manifest("rust-cargo", ["units", "crate_graph", "artifacts"], ["Cargo.toml"]),
  manifest("go-workspace", ["units", "package_graph", "artifacts"], ["go.mod", "go.work"]),
  manifest("zig-closure", ["units", "build_closure"], ["build.zig"]),
  manifest("python-pytest", ["units", "test_ids"], ["pyproject.toml", "pytest.ini"]),
  manifest("jvm-gradle-maven", ["units", "package_graph"], ["build.gradle", "build.gradle.kts", "pom.xml"]),
  manifest("coarse", ["coarse_command"], [], ["read_tree", "run_units"])
]

/**
 * The pinned integrity of a manifest: the digest an installed plugin must present.
 *
 * @category registry
 * @since 1.0.0
 * @throws {never}
 */
export const integrityOf = (plugin: PluginManifest): string => canonicalDigest(["plugin", plugin])

/**
 * The registry: each allowlisted manifest with its pinned integrity.
 *
 * @category constants
 * @since 1.0.0
 */
export const REGISTRY: ReadonlyArray<PluginManifest & { readonly integrity: string }> = MANIFESTS.map((plugin) => ({
  ...plugin,
  integrity: integrityOf(plugin)
}))

const token = (pattern: RegExp, max: number) => Schema.String.check(Schema.isPattern(pattern), Schema.isMaxLength(max))

/**
 * One proposed plugin. Every field is bounded and none can carry a command.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Candidate = Schema.Struct({
  pluginId: token(/^[a-z][a-z0-9-]*$/, 64),
  version: token(/^\d+\.\d+\.\d+$/, 32),
  scope: token(/^(?:\.|(?!\.\.?(?:\/|$))(?!.*\/\.\.?(?:\/|$))[A-Za-z0-9._\-/*]+)$/, 256),
  optionsDigest: token(/^[0-9a-f]{64}$/, 64),
  expectedFactKinds: Schema.Array(token(/^[a-z_]+$/, 32)).check(Schema.isMaxLength(8)),
  capabilities: Schema.optionalKey(Schema.Array(token(/^[a-z_]+$/, 32)).check(Schema.isMaxLength(8)))
})

/**
 * The decoded {@link Candidate}.
 *
 * @category models
 * @since 1.0.0
 */
export type Candidate = typeof Candidate.Type

/**
 * The agent's bounded proposal.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ToolProposal = Schema.Struct({
  inventory: token(/^[0-9a-f]{64}$/, 64),
  previousToolset: token(/^[0-9a-f]{64}$/, 64),
  candidates: Schema.Array(Candidate).check(Schema.isMaxLength(16)),
  reasonCodes: Schema.Array(token(/^[a-z_]+$/, 32)).check(Schema.isMaxLength(8))
})

/**
 * The decoded {@link ToolProposal}.
 *
 * @category models
 * @since 1.0.0
 */
export type ToolProposal = typeof ToolProposal.Type

/**
 * A repository's checks as the tool belt reads them: files, original commands and free-text notes.
 *
 * @category models
 * @since 1.0.0
 */
export interface Inventory {
  readonly files: ReadonlyArray<string>
  readonly commands: ReadonlyArray<{ readonly id: string; readonly cwd: string; readonly run: string }>
  readonly notes: ReadonlyArray<string>
}

/**
 * What the agent is shown: paths, digests and lengths. No repository text.
 *
 * @category models
 * @since 1.0.0
 */
export interface Brief {
  readonly inventory: string
  readonly previousToolset: string
  readonly manifests: ReadonlyArray<{ readonly path: string; readonly plugin: string }>
  readonly commands: ReadonlyArray<{ readonly id: string; readonly cwd: string; readonly digest: string }>
  readonly notes: ReadonlyArray<{ readonly digest: string; readonly length: number }>
  readonly registry: ReadonlyArray<{ readonly id: string; readonly version: string }>
}

const safePath = /^[A-Za-z0-9._\-/]+$/

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1)

/**
 * The digest of an inventory.
 *
 * @category briefs
 * @since 1.0.0
 * @throws {never}
 */
export const inventoryDigest = (inventory: Inventory): string => canonicalDigest(["inventory", inventory])

/**
 * The redacted brief of an inventory.
 *
 * @category briefs
 * @since 1.0.0
 * @throws {never}
 */
export const briefOf = (inventory: Inventory, previousToolset: string): Brief => ({
  inventory: inventoryDigest(inventory),
  previousToolset,
  manifests: inventory.files.filter((path) => safePath.test(path)).flatMap((path) =>
    REGISTRY.filter((plugin) => plugin.manifests.includes(baseName(path))).map((plugin) => ({
      path,
      plugin: plugin.id
    }))
  ),
  commands: inventory.commands.map((command) => ({
    id: command.id,
    cwd: safePath.test(command.cwd) ? command.cwd : canonicalDigest(command.cwd),
    digest: canonicalDigest(command.run)
  })),
  notes: inventory.notes.map((note) => ({ digest: canonicalDigest(note), length: note.length })),
  registry: REGISTRY.map((plugin) => ({ id: plugin.id, version: plugin.version }))
})

/**
 * Why the tool belt could not answer.
 *
 * @category errors
 * @since 1.0.0
 */
export class ToolbeltError extends Data.TaggedError("ToolbeltError")<{ readonly reason: string }> {}

/**
 * A plugin's shadow run: the original commands its units cover and the fact kinds it reported.
 *
 * @category models
 * @since 1.0.0
 */
export interface ShadowReport {
  readonly covered: ReadonlyArray<string>
  readonly facts: ReadonlyArray<string>
}

/**
 * The tool belt's host: the agent, the installed plugins and their shadow runs.
 *
 * @category services
 * @since 1.0.0
 */
export interface ToolbeltShape {
  /** Ask the agent for a proposal; it answers raw text. */
  readonly propose: (brief: Brief) => Effect.Effect<string, ToolbeltError>
  /** The integrity the installed plugin presents, or `null` when none is installed. */
  readonly installed: (id: string, version: string) => Effect.Effect<string | null, ToolbeltError>
  /** Run a candidate in shadow over the inventory. */
  readonly shadow: (candidate: Candidate, inventory: Inventory) => Effect.Effect<ShadowReport, ToolbeltError>
}

/**
 * The tool belt service.
 *
 * @category services
 * @since 1.0.0
 */
export class Toolbelt extends Context.Service<Toolbelt, ToolbeltShape>()("smithers-ci/execution/Toolbelt") {}

/**
 * Why a proposal fell back to the baseline.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Fallback = Schema.Literals(["outage", "malformed", "unsigned", "over_privileged", "shadow_mismatch"])

/**
 * The capability decision: the admitted plugins, or the baseline and why.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ToolsetDecision = Schema.Struct({
  toolset: Schema.NonEmptyString,
  admitted: Schema.Array(Schema.Struct({ pluginId: Schema.String, version: Schema.String, scope: Schema.String })),
  refused: Schema.Array(Schema.Struct({ pluginId: Schema.String, reason: Fallback })),
  fallback: Schema.NullOr(Fallback),
  brief: Schema.NonEmptyString,
  facts: Schema.Array(Schema.String)
})

/**
 * The decoded {@link ToolsetDecision}.
 *
 * @category models
 * @since 1.0.0
 */
export type ToolsetDecision = typeof ToolsetDecision.Type

const decodeProposal = decodeStrict(ToolProposal)

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * The deterministic baseline: every original command as one coarse unit.
 *
 * @category composition
 * @since 1.0.0
 * @throws {never}
 */
export const baseline = (): ReadonlyArray<ToolsetDecision["admitted"][number]> => [
  { pluginId: "coarse", version: "1.0.0", scope: "." }
]

const decisionOf = (
  brief: Brief,
  admitted: ToolsetDecision["admitted"],
  refused: ToolsetDecision["refused"],
  fallback: ToolsetDecision["fallback"],
  facts: ReadonlyArray<string>
): ToolsetDecision => {
  const chosen = fallback === null ? admitted : baseline()
  const sorted = [...chosen].sort((a, b) =>
    compareText(`${a.pluginId}\u0000${a.scope}`, `${b.pluginId}\u0000${b.scope}`)
  )
  return {
    toolset: canonicalDigest(["toolset", sorted]),
    admitted: sorted,
    refused,
    fallback,
    brief: canonicalDigest(brief),
    facts: sortedUnique(facts)
  }
}

const inScope = (scope: string, cwd: string): boolean => {
  if (scope === "." || scope === "**") return true
  const prefix = scope.replace(/\/?\*.*$/, "")
  return cwd === prefix || cwd.startsWith(`${prefix}/`)
}

const admit = (candidate: Candidate, integrity: string | null): ToolsetDecision["refused"][number]["reason"] | null => {
  const entry = REGISTRY.find((plugin) => plugin.id === candidate.pluginId && plugin.version === candidate.version)
  if (entry === undefined || integrity !== entry.integrity) return "unsigned"
  const kinds: ReadonlyArray<string> = entry.factKinds
  const grants: ReadonlyArray<string> = entry.capabilities
  const asked = [
    ...candidate.expectedFactKinds.filter((kind) => !kinds.includes(kind)),
    ...(candidate.capabilities ?? [])
      .filter((capability) => !grants.includes(capability))
  ]
  return asked.length > 0 ? "over_privileged" : null
}

/**
 * Compose the toolset for an inventory: ask the agent, check its proposal, shadow-run it, or keep the baseline.
 *
 * @category composition
 * @since 1.0.0
 * @throws {never}
 */
export const compose = (
  inventory: Inventory,
  previousToolset: string
): Effect.Effect<ToolsetDecision, never, Toolbelt> =>
  Effect.gen(function*() {
    const toolbelt = yield* Toolbelt
    const brief = briefOf(inventory, previousToolset)
    const proposed = yield* Effect.result(toolbelt.propose(brief))
    if (proposed._tag === "Failure") return decisionOf(brief, [], [], "outage", [proposed.failure.reason])
    const decoded = decodeProposal(parse(proposed.success))
    if (!decoded.ok || decoded.value.inventory !== brief.inventory) {
      return decisionOf(brief, [], [], "malformed", [])
    }
    const refused: Array<ToolsetDecision["refused"][number]> = []
    const admitted: Array<ToolsetDecision["admitted"][number]> = []
    const covered = new Set<string>()
    const facts: Array<string> = []
    for (const candidate of decoded.value.candidates) {
      const integrity = yield* Effect.orElseSucceed(
        toolbelt.installed(candidate.pluginId, candidate.version),
        () => null
      )
      const reason = admit(candidate, integrity)
      if (reason !== null) {
        refused.push({ pluginId: candidate.pluginId, reason })
        continue
      }
      const report = yield* Effect.result(toolbelt.shadow(candidate, inventory))
      const scoped = inventory.commands.filter((command) => inScope(candidate.scope, command.cwd)).map((c) => c.id)
      const faithful = report._tag === "Success" && report.success.facts.length > 0 &&
        report.success.facts.every((fact) => candidate.expectedFactKinds.includes(fact)) &&
        scoped.every((id) => report.success.covered.includes(id))
      if (!faithful) {
        refused.push({ pluginId: candidate.pluginId, reason: "shadow_mismatch" })
        continue
      }
      for (const id of report.success.covered) covered.add(id)
      facts.push(...report.success.facts.map((fact) => `${candidate.pluginId}:${fact}`))
      admitted.push({ pluginId: candidate.pluginId, version: candidate.version, scope: candidate.scope })
    }
    const missing = inventory.commands.some((command) => !covered.has(command.id))
    const fallback = refused[0]?.reason ?? (admitted.length === 0 || missing ? "shadow_mismatch" : null)
    return decisionOf(brief, admitted, refused, fallback, facts)
  })

/**
 * Answer a `proposeTools` demand with the composed decision under its join key.
 *
 * @category composition
 * @since 1.0.0
 * @throws {never}
 */
export const proposeTools = (
  key: string,
  demand: Extract<Demand, { readonly kind: "proposeTools" }>,
  inventory: Inventory,
  issuer: string
): Effect.Effect<Answer, never, Toolbelt> =>
  Effect.map(compose(inventory, demand.allowed), (decision) => answer(key, demand.inventory, issuer, decision))

const InventorySchema = Schema.Struct({
  files: Schema.Array(Schema.String),
  commands: Schema.Array(Schema.Struct({ id: Schema.String, cwd: Schema.String, run: Schema.String })),
  notes: Schema.Array(Schema.String)
})

/**
 * The durable step composing one toolset.
 *
 * @category flows
 * @since 1.0.0
 */
export const PluginStep = Action.make("ci/l1/PluginStep", {
  payload: { inventory: InventorySchema, previousToolset: Schema.NonEmptyString },
  success: ToolsetDecision,
  nondeterministic: true
})

/**
 * The durable flow composing the toolset of one inventory; the recorded decision replays.
 *
 * @category flows
 * @since 1.0.0
 */
export const PluginFlow = Flow.make("ci/l1/plugins", {
  description: "Compose the allowlisted tool plugins for one inventory.",
  modelInvocable: false,
  payload: { inventory: InventorySchema, previousToolset: Schema.NonEmptyString },
  success: ToolsetDecision,
  body: Node.capture({}, (payload) => PluginStep.call(payload))
})

/**
 * Registers {@link PluginFlow} with the host's flow engine over the tool belt.
 *
 * @category layers
 * @since 1.0.0
 */
export const layer = Interpreter.layerWithImplementations(
  PluginFlow,
  PluginStep.toLayer(({ inventory, previousToolset }) => compose(inventory, previousToolset))
)
