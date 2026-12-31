/**
 * Statistical selection for Bun. A skip is a prediction, never a cache entry.
 *
 * @since 1.0.0
 */

import { bunGraph, type BunGraphCache } from "./BunGraph.ts"
import type { CandidateTarget, MandatoryPolicy, PendingChange } from "./Contract.ts"
import { HistoryIndex } from "./Features.ts"
import { type PredictiveModel, predictVector } from "./Gbdt.ts"
import { sigmoid, structuralPrior } from "./Prior.ts"
import { isMandatoryTarget } from "./Rules.ts"

/**
 * Use a repository snapshot from the revision being scored. Reuse the import
 * index between revisions. History must contain only completed earlier runs.
 *
 * @category models
 * @since 1.0.0
 */
export interface BunSelectionOptions {
  readonly files: ReadonlyMap<string, string>
  readonly changed: ReadonlyArray<string>
  readonly commit: string
  readonly at: number
  readonly cache?: BunGraphCache | undefined
  readonly syntax?: Parameters<typeof bunGraph>[2]
  readonly sourceOnly?: ReadonlySet<string> | undefined
  readonly projects?: ReadonlyArray<string> | undefined
  readonly threshold?: number | undefined
  readonly model?: PredictiveModel | undefined
  readonly history?: HistoryIndex | undefined
  readonly mandatory?: MandatoryPolicy | undefined
}

const packageOf = (files: ReadonlyMap<string, string>, path: string): string => {
  let dir = path
  while (dir.includes("/")) {
    dir = dir.slice(0, dir.lastIndexOf("/"))
    if (files.has(dir + "/package.json")) return dir
  }
  return "."
}

/**
 * Build one candidate per Bun test file, with its own reverse-import distance.
 * Target identities are repository-relative paths, also used by training data.
 *
 * @category modeling
 * @since 1.0.0
 */
export const bunChange = (
  options: BunSelectionOptions
): PendingChange & { syntaxHits: number; syntaxMisses: number } => {
  const graph = bunGraph(options.files, options.cache, options.syntax)
  const affected = graph.affected(options.changed)
  const projects = options.projects && new Set(options.projects)
  const candidates: Array<CandidateTarget> = []
  for (const target of graph.tests) {
    const project = packageOf(options.files, target)
    if (projects && !projects.has(project)) continue
    if (options.sourceOnly?.has(project) && !target.startsWith((project === "." ? "" : project + "/") + "src/")) {
      continue
    }
    const distance = affected.get(target) ?? -1
    const reachable = distance >= 0
    candidates.push({
      target,
      project,
      rule: "bun:test",
      graphDistance: distance,
      impact: {
        directInputMatch: distance === 0,
        affectedInputRatio: distance === 0 ? 1 : 0,
        conservativeSelection: false,
        importReachable: reachable,
        importDistance: distance,
        symbolOverlapRatio: 0,
        affectedTestFiles: reachable ? 1 : 0,
        affectedTestFileRatio: reachable ? 1 : 0,
        exportedSignatureChange: false,
        runtimeBodyChange: false,
        typeOnlyChange: false,
        commentOnlyChange: false,
        hasOpenImport: false,
        unitGranularity: true
      }
    })
  }
  return {
    commit: options.commit,
    at: options.at,
    files: options.changed,
    candidates,
    syntaxHits: graph.syntaxHits,
    syntaxMisses: graph.syntaxMisses
  }
}

/**
 * Score each file with the Smithers classifier. With no trained model, use its
 * structural prior. The cutoff applies independently, without a minimum batch.
 *
 * @category inference
 * @since 1.0.0
 */
export const selectBunTests = (options: BunSelectionOptions) => {
  const threshold = options.threshold ?? 0.95
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError("Bun selection threshold must be between 0 and 1.")
  }
  const change = bunChange(options)
  const model = options.model
  const history = options.history ?? (model ? HistoryIndex.fromSummary(model.history) : new HistoryIndex())
  const decisions = change.candidates.map((candidate) => {
    const vector = history.extract(change, candidate)
    const distance = candidate.graphDistance
    const score = model ? predictVector(model, vector).probability : sigmoid(structuralPrior(vector).logOdds)
    const reason = distance === 0 ? "edited" : isMandatoryTarget(candidate, options.mandatory) ?
      "mandatory" :
      score >= threshold
      ? "flagged"
      : "predicted-skip"
    return {
      file: candidate.target,
      project: candidate.project,
      distance,
      score,
      reason,
      run: reason !== "predicted-skip"
    }
  })
  return {
    commit: options.commit,
    syntaxHits: change.syntaxHits,
    syntaxMisses: change.syntaxMisses,
    classifier: model?.receipt.modelDigest ?? "structural-prior",
    threshold,
    selected: decisions.filter((decision) => decision.run).length,
    total: decisions.length,
    decisions
  }
}
