/**
 * The content-addressed graph IR: deterministic edges, the optimistic
 * assumption overlay (always a subset of the strict graph) and its widening,
 * dependency closures and the scoped digests cache silences are keyed by.
 *
 * @since 1.0.0
 */

import { canonicalDigest, compareText, sortedUnique } from "./Math.ts"
import type { Assumption, Graph, Obligation } from "./ModelCore.ts"
import type { Inspection } from "./ModelEvents.ts"

/**
 * Build the graph of a frozen obligation set from its inspection.
 *
 * @category graph
 * @since 1.0.0
 * @throws {never}
 */
export const makeGraph = (inspection: Inspection, obligations: ReadonlyArray<Obligation>, rules: string): Graph => {
  const units = [...inspection.units]
    .map((unit) => ({ ...unit, deps: sortedUnique(unit.deps) }))
    .sort((a, b) => compareText(a.id, b.id))
  const edges = units.flatMap((unit) => unit.deps.map((dep) => [unit.id, dep] as const))
  return {
    inventory: inspection.inventory,
    rulesVersion: rules,
    units,
    required: [...obligations],
    labels: inspection.labels,
    declarations: [...inspection.declarations].sort(([a], [b]) => compareText(a, b)),
    deterministicEdges: canonicalDigest(edges)
  }
}

/**
 * Content digest of a graph.
 *
 * @category graph
 * @since 1.0.0
 * @throws {never}
 */
export const graphDigest = (graph: Graph): string => canonicalDigest(graph)

const depsOf = (graph: Graph): ReadonlyMap<string, ReadonlyArray<string>> =>
  new Map(graph.units.map((unit) => [unit.id, unit.deps]))

/**
 * Arm the proposed assumptions that only omit existing strict edges; a statically violated or invalid one is dropped.
 *
 * @category overlay
 * @since 1.0.0
 * @throws {never}
 */
export const armAssumptions = (graph: Graph, proposed: ReadonlyArray<Assumption>): ReadonlyArray<Assumption> => {
  const deps = depsOf(graph)
  return proposed
    .filter((assumption) => assumption.status === "proposed" || assumption.status === "armed")
    .filter((assumption) =>
      assumption.omits.length > 0 && assumption.omits.every((dep) => deps.get(assumption.site)?.includes(dep) === true)
    )
    .map((assumption) => ({ ...assumption, status: "armed" as const }))
    .sort((a, b) => compareText(a.id, b.id))
}

/**
 * Effective dependencies: the strict graph minus the edges armed assumptions omit.
 *
 * @category overlay
 * @since 1.0.0
 * @throws {never}
 */
export const effectiveDeps = (
  graph: Graph,
  assumptions: ReadonlyArray<Assumption>
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const omitted = new Set(
    assumptions.filter((assumption) => assumption.status === "armed")
      .flatMap((assumption) => assumption.omits.map((dep) => `${assumption.site}\u0000${dep}`))
  )
  return new Map(
    graph.units.map((unit) => [unit.id, unit.deps.filter((dep) => !omitted.has(`${unit.id}\u0000${dep}`))])
  )
}

/**
 * Widen: mark `ids` violated so their omitted edges return to the effective graph.
 *
 * @category overlay
 * @since 1.0.0
 * @throws {never}
 */
export const widen = (
  assumptions: ReadonlyArray<Assumption>,
  ids: ReadonlySet<string>,
  status: "violated_static" | "violated_runtime"
): ReadonlyArray<Assumption> =>
  assumptions.map((assumption) => ids.has(assumption.id) ? { ...assumption, status } : assumption)

/**
 * The unit and every unit it transitively depends on in the strict graph.
 *
 * @category graph
 * @since 1.0.0
 * @throws {never}
 */
export const closure = (graph: Graph, unit: string): ReadonlyArray<string> => {
  const deps = depsOf(graph)
  const seen = new Set<string>()
  const stack = [unit]
  while (stack.length > 0) {
    const next = stack.pop()!
    if (seen.has(next) || !deps.has(next)) continue
    seen.add(next)
    stack.push(...deps.get(next)!)
  }
  return [...seen].sort(compareText)
}

/**
 * The units and every unit that transitively depends on them.
 *
 * @category graph
 * @since 1.0.0
 * @throws {never}
 */
export const dependents = (graph: Graph, units: ReadonlyArray<string>): ReadonlyArray<string> => {
  const reverse = new Map<string, Array<string>>()
  for (const unit of graph.units) {
    for (const dep of unit.deps) reverse.set(dep, [...(reverse.get(dep) ?? []), unit.id])
  }
  const seen = new Set<string>()
  const stack = [...units]
  while (stack.length > 0) {
    const next = stack.pop()!
    if (seen.has(next)) continue
    seen.add(next)
    stack.push(...(reverse.get(next) ?? []))
  }
  return [...seen].sort(compareText)
}

/**
 * Digest of the structure of one target's own dependency closure: each member's id, rule, attributes, declared
 * outputs, capabilities and edges. It never includes a member's per-commit input contents, so an ordinary source
 * edit leaves the scope (and the recurrences and silences keyed by it) unchanged, and an unrelated refinement
 * elsewhere in the graph does too.
 *
 * @category scope
 * @since 1.0.0
 * @throws {never}
 */
export const obligationScope = (graph: Graph | null, unit: string): string => {
  if (graph === null || !graph.units.some((candidate) => candidate.id === unit)) {
    return canonicalDigest(["absent", unit])
  }
  const members = new Set(closure(graph, unit))
  return canonicalDigest(
    graph.units.filter((candidate) => members.has(candidate.id))
      .map(({ attrs, capabilities, deps, id, outputs, rule }) => [id, rule, attrs, outputs, capabilities, deps])
  )
}

/**
 * `hash(obligationScope, toolsetScope, modelScope, trustScope)`.
 *
 * @category scope
 * @since 1.0.0
 * @throws {never}
 */
export const scopeDigestOf = (
  obligation: string,
  toolset: string,
  model: string,
  trust: string
): string => canonicalDigest(["scope", obligation, toolset, model, trust])
