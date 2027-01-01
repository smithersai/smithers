/**
 * The one causal scorer of Layer 1 (`predictive-features-v4`).
 *
 * It extends the 51 predictive signals with Bazel key class and preview reuse,
 * `.d.ts` boundary eligibility, optimistic LSP reachability, active
 * assumptions and static violations, guard trap recency, observed-read
 * overlap, VM module co-load, plugin graph distance and language-shift delta,
 * and two causal enrichment signals gated by `asOfOrder <= commit.order`.
 * Every signal may be missing; a missing signal contributes its own missing
 * weight and is listed, never ignored.
 *
 * A bundled structural prior scores from the first commit, and fresh
 * attributable outcomes update it online, so a host with no policy layer keeps
 * learning. A generation trained elsewhere replaces the base whole and carries
 * its calibration histogram. The scorer abstains (the host runs the full
 * prioritized order) on a missing diff, malformed signals, a protected change,
 * a stale injected generation, drift from that histogram (`PSI > 0.25`) or low
 * support.
 *
 * @since 1.0.0
 */

import {
  canonicalDigest,
  compareText,
  populationStabilityIndex,
  riskDensityOf,
  scoreHistogram,
  sigmoid,
  toPpm
} from "./Math.ts"
import type { Commit, Decision, Generation, Reason, Score, UserHint } from "./ModelCore.ts"
import type { Analysis, TrainedGeneration, VerificationRecord } from "./ModelEvents.ts"
import type { ClassifierState, Label, State, Weights } from "./ModelState.ts"

/**
 * The 51 signals of the legacy predictive model, in their fixed order.
 *
 * @category features
 * @since 1.0.0
 */
export const LEGACY_FEATURE_NAMES = [
  "graph_distance_norm",
  "graph_reachable",
  "same_project",
  "max_dir_prefix_ratio",
  "token_overlap_dice",
  "direct_test_file_match",
  "target_kind_prior",
  "docs_only_change",
  "docs_target_match",
  "config_build_change",
  "test_count_log",
  "changed_files_log",
  "changed_projects_log",
  "changed_lines_log",
  "target_duration_log",
  "dependency_count_log",
  "dependent_count_log",
  "file_target_max_rate",
  "file_target_noisy_or",
  "file_target_ever_failed",
  "file_target_recency",
  "dir_target_max_rate",
  "ext_target_max_rate",
  "project_pair_rate",
  "target_fail_rate_7d",
  "target_fail_rate_14d",
  "target_fail_rate_28d",
  "target_fail_rate_56d",
  "target_fail_rate_decayed",
  "target_fail_streak_log",
  "target_flake_rate_28d",
  "target_novelty",
  "file_churn_14d_log",
  "file_churn_56d_log",
  "direct_input_match",
  "affected_input_ratio",
  "conservative_selection",
  "import_reachable",
  "import_distance_norm",
  "symbol_overlap_ratio",
  "affected_test_files_log",
  "affected_test_file_ratio",
  "exported_signature_change",
  "runtime_body_change",
  "type_only_change",
  "comment_only_change",
  "has_open_import",
  "direct_source_to_test_hit",
  "prior_target_failed",
  "target_transition_rate",
  "surface_affinity"
] as const

/**
 * First-principles signals the host measures beyond the legacy 51.
 *
 * @category features
 * @since 1.0.0
 */
export const V4_HOST_FEATURE_NAMES = [
  "bazel_key_class_reuse",
  "bazel_preview_reuse",
  "dts_boundary_eligible",
  "lsp_reachable",
  "lsp_active_assumptions_log",
  "lsp_static_violations_log",
  "guard_trap_recency",
  "os_observed_read_overlap",
  "vm_module_coload_rate",
  "plugin_graph_distance_norm",
  "plugin_language_shift_delta"
] as const

/**
 * Signals the scorer derives from the causal enrichment channels.
 *
 * @category features
 * @since 1.0.0
 */
export const ENRICHMENT_FEATURE_NAMES = ["user_hint_critical", "external_context_present"] as const

/**
 * Every `predictive-features-v4` signal, in order.
 *
 * @category features
 * @since 1.0.0
 */
export const FEATURE_NAMES = [...LEGACY_FEATURE_NAMES, ...V4_HOST_FEATURE_NAMES, ...ENRICHMENT_FEATURE_NAMES] as const

/**
 * The feature set identifier.
 *
 * @category features
 * @since 1.0.0
 */
export const FEATURE_SET = "predictive-features-v4"

/**
 * How many values the host supplies per unit (legacy plus v4 host signals).
 *
 * @category features
 * @since 1.0.0
 */
export const HOST_FEATURE_COUNT = LEGACY_FEATURE_NAMES.length + V4_HOST_FEATURE_NAMES.length

/**
 * Abstain when the population stability index of recent scores exceeds this.
 *
 * @category hygiene
 * @since 1.0.0
 */
export const DRIFT_PSI_LIMIT = 0.25

/**
 * Drift is measured only once this many recent scores exist.
 *
 * @category hygiene
 * @since 1.0.0
 */
export const DRIFT_MIN_SCORES = 20

/**
 * An injected generation is stale this many accepted orders after its training cut.
 *
 * @category hygiene
 * @since 1.0.0
 */
export const STALE_AFTER_ORDERS = 1000

/**
 * Abstain until this many genuine failing outcomes support the generation.
 *
 * @category hygiene
 * @since 1.0.0
 */
export const MIN_POSITIVE_SUPPORT = 30

const RECENT_WINDOW = 200
const PENDING_WINDOW = 4096
const LEARNING_RATE = 0.05
const MISSING_WEIGHT = 0.1

const PRIOR_OVERRIDES: Readonly<Record<string, number>> = {
  graph_distance_norm: -0.8,
  graph_reachable: 1.2,
  same_project: 0.4,
  direct_test_file_match: 1,
  docs_only_change: -1.5,
  docs_target_match: 0.5,
  config_build_change: 0.9,
  file_target_max_rate: 1.4,
  file_target_noisy_or: 1.1,
  target_fail_rate_decayed: 1.3,
  target_novelty: 0.7,
  direct_input_match: 1.5,
  conservative_selection: 0.6,
  import_reachable: 1.1,
  import_distance_norm: -0.6,
  exported_signature_change: 0.8,
  runtime_body_change: 0.7,
  type_only_change: -0.6,
  comment_only_change: -1.2,
  has_open_import: 0.5,
  direct_source_to_test_hit: 1.2,
  prior_target_failed: 0.9,
  bazel_key_class_reuse: -0.7,
  bazel_preview_reuse: -0.9,
  dts_boundary_eligible: -0.5,
  lsp_reachable: 1.3,
  lsp_active_assumptions_log: 0.3,
  lsp_static_violations_log: 1.6,
  guard_trap_recency: 1.4,
  os_observed_read_overlap: 1.2,
  vm_module_coload_rate: 0.8,
  plugin_graph_distance_norm: -0.4,
  plugin_language_shift_delta: 0.9,
  user_hint_critical: 2,
  external_context_present: 0.25
}

/**
 * The bundled structural prior: deterministic weights for every v4 signal.
 *
 * @category model
 * @since 1.0.0
 */
export const structuralPrior: Weights = {
  weights: FEATURE_NAMES.map((name) => PRIOR_OVERRIDES[name] ?? 0.15),
  missingWeights: FEATURE_NAMES.map(() => MISSING_WEIGHT),
  bias: -3
}

const zeroWeights: Weights = {
  weights: FEATURE_NAMES.map(() => 0),
  missingWeights: FEATURE_NAMES.map(() => 0),
  bias: 0
}

const generationOf = (base: Weights, online: Weights, labels: ReadonlyArray<Label>, version: number, cut: string) => ({
  features: canonicalDigest([FEATURE_SET, FEATURE_NAMES]),
  weights: canonicalDigest([base, online]),
  trainingCut: cut,
  labels: canonicalDigest(labels.map((label) => [label.decisionId, label.unit, label.failed])),
  calibration: canonicalDigest("identity"),
  pluginSet: canonicalDigest([]),
  version
})

/**
 * The scorer state of a new line: the structural prior with no support.
 *
 * @category model
 * @since 1.0.0
 * @throws {never}
 */
export const initialClassifier = (): ClassifierState => ({
  generation: generationOf(structuralPrior, zeroWeights, [], 0, canonicalDigest("structural-prior")),
  base: structuralPrior,
  online: zeroWeights,
  external: false,
  trainedAtOrder: 0,
  positives: 0,
  negatives: 0,
  baseline: scoreHistogram([]),
  recent: [],
  pending: [],
  labels: []
})

const globPattern = (glob: string): RegExp => {
  let source = ""
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!
    if (char === "*" && glob[index + 1] === "*") {
      source += ".*"
      index++
    } else if (char === "*") source += "[^/]*"
    else if (char === "?") source += "[^/]"
    else source += /[\\^$.+()|[\]{}]/.test(char) ? `\\${char}` : char
  }
  return new RegExp(`^${source}$`)
}

/**
 * Whether `value` matches the glob (`**` any path, `*` one segment, `?` one character).
 *
 * @category enrichment
 * @since 1.0.0
 * @throws {never}
 */
export const matchesGlob = (glob: string, value: string): boolean => globPattern(glob).test(value)

/**
 * The enrichment usable for a commit at `order`: only entries with `asOfOrder <= order`.
 *
 * @category enrichment
 * @since 1.0.0
 * @throws {never}
 */
export const usableEnrichment = (enrichment: State["enrichment"], order: number) => ({
  userHints: enrichment.userHints.filter((hint) => hint.asOfOrder <= order),
  externalContext: enrichment.externalContext.filter((context) => context.asOfOrder <= order)
})

const hintCritical = (hints: ReadonlyArray<UserHint>, unit: string, changed: ReadonlyArray<string>): boolean =>
  hints.some((hint) =>
    (hint.criticalTargetPatterns ?? []).some((pattern) => matchesGlob(pattern, unit)) ||
    (hint.criticalFileGlobs ?? []).some((glob) => changed.some((file) => matchesGlob(glob, file)))
  )

/**
 * Sum of effective weights over one vector: each present value times its weight, each missing value its missing weight.
 *
 * @category model
 * @since 1.0.0
 * @throws {never}
 */
export const contributionsOf = (
  classifier: ClassifierState,
  values: ReadonlyArray<number | null>
): { readonly margin: number; readonly contributions: ReadonlyArray<number> } => {
  const contributions = FEATURE_NAMES.map((_, i) => {
    const value = values[i] ?? null
    return value === null
      ? classifier.base.missingWeights[i]! + classifier.online.missingWeights[i]!
      : (classifier.base.weights[i]! + classifier.online.weights[i]!) * value
  })
  return {
    margin: classifier.base.bias + classifier.online.bias + contributions.reduce((sum, value) => sum + value, 0),
    contributions
  }
}

/**
 * The first reason the scorer must abstain for this step, or `null`.
 *
 * @category hygiene
 * @since 1.0.0
 * @throws {never}
 */
export const abstainReason = (
  classifier: ClassifierState,
  input: {
    readonly diffKnown: boolean
    readonly malformed: boolean
    readonly protected: boolean
    readonly order: number
  }
): string | null => {
  if (!input.diffKnown) return "missing_diff"
  if (input.malformed) return "malformed_signals"
  if (input.protected) return "protected_change"
  if (classifier.external && input.order - classifier.trainedAtOrder > STALE_AFTER_ORDERS) return "stale"
  if (classifier.external && classifier.recent.length >= DRIFT_MIN_SCORES) {
    const actual = scoreHistogram(classifier.recent.map((ppm) => ppm / 1e6))
    if (populationStabilityIndex(classifier.baseline, actual) > DRIFT_PSI_LIMIT) return "drift"
  }
  if (classifier.positives < MIN_POSITIVE_SUPPORT) return "low_support"
  return null
}

/**
 * Inputs of one scoring step.
 *
 * @category model
 * @since 1.0.0
 */
export interface ScoreInput {
  readonly classifier: ClassifierState
  readonly enrichment: State["enrichment"]
  readonly commit: Commit
  readonly analysis: Analysis
  readonly units: ReadonlyArray<string>
  readonly stepId: string
  readonly epoch: number
  readonly graph: string
  readonly assumptions: ReadonlyArray<string>
}

/**
 * Score every unit of the graph once and produce the step's one decision and the updated scorer state.
 *
 * @category model
 * @since 1.0.0
 * @throws {never}
 */
export const decide = (input: ScoreInput): { readonly decision: Decision; readonly classifier: ClassifierState } => {
  const { analysis, classifier, commit } = input
  const usable = usableEnrichment(input.enrichment, commit.order)
  const byUnit = new Map(analysis.units.map((entry) => [entry.unit, entry]))
  let malformed = false
  const support = classifier.positives + classifier.negatives
  const vectors = [...input.units].sort(compareText).map((unit) => {
    const entry = byUnit.get(unit)
    const host = entry?.values ?? []
    if (host.length !== HOST_FEATURE_COUNT) malformed = true
    const values: ReadonlyArray<number | null> = [
      ...Array.from({ length: HOST_FEATURE_COUNT }, (_, i) => host.length === HOST_FEATURE_COUNT ? host[i]! : null),
      hintCritical(usable.userHints, unit, analysis.changedFiles) ? 1 : 0,
      usable.externalContext.length > 0 ? 1 : 0
    ]
    return { unit, values, durationMs: entry?.durationMs ?? 0 }
  })
  const scored = vectors.map(({ durationMs, unit, values }) => {
    const { contributions, margin } = contributionsOf(classifier, values)
    const p = sigmoid(margin)
    const upper = Math.min(1, p + 1.6448536269514722 * Math.sqrt((p * (1 - p)) / (support + 1)) + 1 / (support + 2))
    const reasons: Array<Reason> = contributions
      .map((contribution, i) => ({ unit, signal: FEATURE_NAMES[i]!, contribution }))
      .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution) || compareText(a.signal, b.signal))
      .slice(0, 3)
    return { unit, values, durationMs, p, upper, reasons, density: riskDensityOf(p, durationMs, 0.5) }
  })
  const ranked = [...scored].sort((a, b) => b.density - a.density || compareText(a.unit, b.unit))
  const rankOf = new Map(ranked.map((entry, index) => [entry.unit, index]))
  const scores: ReadonlyArray<Score> = scored.map((entry) => ({
    unit: entry.unit,
    riskPpm: toPpm(entry.p),
    upperRiskPpm: toPpm(entry.upper),
    durationMs: entry.durationMs,
    signals: canonicalDigest(entry.values),
    rank: rankOf.get(entry.unit)!
  }))
  const missing = [
    ...new Set(
      scored.flatMap((entry) =>
        entry.values.flatMap((value, i) => value === null ? [`${entry.unit}:${FEATURE_NAMES[i]!}`] : [])
      )
    )
  ]
  const protectedChange = scored.some((entry) => entry.values[HOST_FEATURE_COUNT] === 1)
  const abstain = abstainReason(classifier, {
    diffKnown: analysis.diffKnown && commit.diff !== null,
    malformed,
    protected: protectedChange,
    order: commit.order
  })
  const generation = canonicalDigest(classifier.generation)
  const features = canonicalDigest([FEATURE_SET, scored.map((entry) => [entry.unit, entry.values])])
  const body = {
    stepId: input.stepId,
    oid: commit.oid,
    epoch: input.epoch,
    graph: input.graph,
    generation,
    features,
    scores,
    abstain,
    assumptions: [...input.assumptions],
    missing,
    reasons: scored.flatMap((entry) => entry.reasons)
  }
  const decision: Decision = { id: canonicalDigest(body), ...body }
  const pending = [
    ...classifier.pending,
    ...scored.map((entry) => ({ decisionId: decision.id, oid: commit.oid, unit: entry.unit, values: entry.values }))
  ].slice(-PENDING_WINDOW)
  const recent = [...classifier.recent, ...scores.map((score) => score.riskPpm)].slice(-RECENT_WINDOW)
  return { decision, classifier: { ...classifier, pending, recent } }
}

const step = (online: Weights, classifier: ClassifierState, label: Label): Weights => {
  const current = { ...classifier, online }
  const g = (label.failed ? 1 : 0) - sigmoid(contributionsOf(current, label.values).margin)
  return {
    weights: online.weights.map((w, i) => label.values[i] === null ? w : w + LEARNING_RATE * g * label.values[i]!),
    missingWeights: online.missingWeights.map((w, i) => label.values[i] === null ? w + LEARNING_RATE * g : w),
    bias: online.bias + LEARNING_RATE * g
  }
}

const retrain = (classifier: ClassifierState, labels: ReadonlyArray<Label>, removed: ReadonlyArray<Label>) => {
  const online = labels.reduce((weights, label) => step(weights, classifier, label), zeroWeights)
  const failed = removed.filter((label) => label.failed).length
  return {
    ...classifier,
    online,
    labels,
    positives: classifier.positives - failed,
    negatives: classifier.negatives - (removed.length - failed),
    generation: generationOf(
      classifier.base,
      online,
      labels,
      classifier.generation.version + 1,
      classifier.generation.trainingCut
    )
  }
}

/**
 * Whether one outcome is a complete attributable fresh label: a fresh pass or a failure whose every try agrees.
 *
 * @category learning
 * @since 1.0.0
 * @throws {never}
 */
export const attributable = (outcome: VerificationRecord["outcomes"][number]): boolean =>
  outcome.tries.length > 0 &&
  ((outcome.status === "passed_fresh" && outcome.tries.every((t) => t === "pass")) ||
    (outcome.status === "failed" && outcome.tries.every((t) => t === "fail")))

/**
 * Learn online from late fresh truth. Cache hits, skips, cancellations, infrastructure errors and mixed attempts never label.
 *
 * @category learning
 * @since 1.0.0
 * @throws {never}
 */
export const learn = (classifier: ClassifierState, record: VerificationRecord, order: number): ClassifierState => {
  const fresh: Array<Label> = []
  const consumed = new Set<string>()
  for (const outcome of record.outcomes) {
    const pending = classifier.pending.find((entry) =>
      entry.decisionId === record.decisionId && entry.oid === record.oid && entry.unit === outcome.unit
    )
    if (pending === undefined || !attributable(outcome)) continue
    consumed.add(outcome.unit)
    fresh.push({ ...pending, failed: outcome.status === "failed" })
  }
  if (fresh.length === 0) return classifier
  const online = fresh.reduce((weights, label) => step(weights, classifier, label), classifier.online)
  const labels = [...classifier.labels, ...fresh]
  const positives = classifier.positives + fresh.filter((label) => label.failed).length
  return {
    ...classifier,
    online,
    labels,
    positives,
    negatives: classifier.negatives + fresh.filter((label) => !label.failed).length,
    trainedAtOrder: Math.max(classifier.trainedAtOrder, order),
    pending: classifier.pending.filter((entry) =>
      !(entry.decisionId === record.decisionId && consumed.has(entry.unit))
    ),
    generation: generationOf(
      classifier.base,
      online,
      labels,
      classifier.generation.version + 1,
      classifier.generation.trainingCut
    )
  }
}

/**
 * Revoke every label learned from `oids` and replay the survivors from the base.
 *
 * @category learning
 * @since 1.0.0
 * @throws {never}
 */
export const revokeLabels = (classifier: ClassifierState, oids: ReadonlySet<string>): ClassifierState => {
  const labels = classifier.labels.filter((label) => !oids.has(label.oid))
  const removed = classifier.labels.filter((label) => oids.has(label.oid))
  return removed.length === 0 ? classifier : retrain(classifier, labels, removed)
}

/**
 * Install a generation trained elsewhere, or `null` when its shape does not match this feature set.
 *
 * @category learning
 * @since 1.0.0
 * @throws {never}
 */
export const install = (classifier: ClassifierState, trained: TrainedGeneration): ClassifierState | null => {
  if (
    trained.weights.length !== FEATURE_NAMES.length ||
    trained.missingWeights.length !== FEATURE_NAMES.length ||
    trained.baseline.length !== 10 ||
    trained.generation.features !== canonicalDigest([FEATURE_SET, FEATURE_NAMES])
  ) return null
  return {
    ...classifier,
    generation: trained.generation satisfies Generation,
    base: { weights: trained.weights, missingWeights: trained.missingWeights, bias: trained.bias },
    online: zeroWeights,
    external: true,
    trainedAtOrder: trained.trainedAtOrder,
    positives: trained.positives,
    negatives: trained.negatives,
    baseline: trained.baseline,
    recent: [],
    labels: []
  }
}

/**
 * The digest a trained generation must declare for `features`.
 *
 * @category features
 * @since 1.0.0
 * @throws {never}
 */
export const featureSetDigest = (): string => canonicalDigest([FEATURE_SET, FEATURE_NAMES])
