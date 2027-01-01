/**
 * Node argument parsing adapter for the `smithers-ci predict` command.
 *
 * @since 1.0.0
 */

import { parseArgs } from "node:util"
import type { BenchmarkScope } from "./BenchmarkSchema.ts"
import type { DatasetProvenance, PredictiveMode, Stage } from "./Contract.ts"

/**
 * Parsed options for `smithers-ci predict`.
 *
 * @category models
 * @since 1.0.0
 */
export interface PredictCliOptions {
  readonly subcommand: string
  readonly dir?: string | undefined
  readonly data?: string | undefined
  readonly out?: string | undefined
  readonly exclusionsOut?: string | undefined
  readonly corpus?: string | undefined
  readonly scope?: BenchmarkScope | undefined
  readonly repos?: ReadonlyArray<string> | undefined
  readonly criticalTargets?: ReadonlyArray<string> | undefined
  readonly maxFastRepos?: number | undefined
  readonly maxFastRuns?: number | undefined
  readonly changed?: ReadonlyArray<string> | undefined
  readonly profile?: string | undefined
  readonly trace?: ReadonlyArray<string> | undefined
  readonly testList?: string | undefined
  readonly model?: string | undefined
  readonly threshold?: number | undefined
  readonly run?: boolean | undefined
  readonly audit?: boolean | undefined
  readonly packageScripts?: boolean | undefined
  readonly base?: string | undefined
  readonly commit?: string | undefined
  readonly repoDir?: string | undefined
  readonly targetIndex?: string | undefined
  readonly targetIndexDir?: string | undefined
  readonly targets?: ReadonlyArray<string> | undefined
  readonly baseline?: string | undefined
  readonly candidate?: string | undefined
  readonly historyMode?: "streaming" | "frozen" | undefined
  readonly stage?: Stage | undefined
  readonly mode?: PredictiveMode | undefined
  readonly provenance?: DatasetProvenance | undefined
  readonly repo?: string | undefined
  readonly ecosystem?: string | undefined
  readonly holdout?: number | undefined
  readonly seed?: number | undefined
  readonly json: boolean
  readonly help: boolean
}

const VALID_STAGES = new Set<string>(["agent", "local", "draft", "pr", "merge", "release"])
const VALID_MODES = new Set<string>(["off", "prioritize", "shadow", "select"])
const VALID_SCOPES = new Set<string>(["fast", "full"])
const VALID_HISTORY_MODES = new Set<string>(["streaming", "frozen"])
const VALID_PROVENANCES = new Set<string>([
  "real-production-ci",
  "real-local-workspace",
  "controlled-synthetic",
  "imported-external"
])

/**
 * Strict CLI argument parser for `smithers-ci predict`.
 *
 * @category parsing
 * @since 1.0.0
 */
export const parsePredictArgs = (args: ReadonlyArray<string>): PredictCliOptions => {
  const first = args[0]
  const hasSubcommand = first !== undefined && !first.startsWith("-")
  const subcommand = hasSubcommand ? first : ""
  const rest = hasSubcommand ? args.slice(1) : [...args]
  const { values } = parseArgs({
    args: rest,
    options: {
      dir: { type: "string" },
      data: { type: "string" },
      out: { type: "string" },
      "exclusions-out": { type: "string" },
      corpus: { type: "string" },
      scope: { type: "string" },
      repos: { type: "string" },
      "critical-targets": { type: "string" },
      "max-fast-repos": { type: "string" },
      "max-fast-runs": { type: "string" },
      changed: { type: "string", multiple: true },
      profile: { type: "string" },
      trace: { type: "string", multiple: true },
      "test-list": { type: "string" },
      model: { type: "string" },
      threshold: { type: "string" },
      run: { type: "boolean" },
      audit: { type: "boolean" },
      "package-scripts": { type: "boolean" },
      base: { type: "string" },
      commit: { type: "string" },
      "repo-dir": { type: "string" },
      "target-index": { type: "string" },
      "target-index-dir": { type: "string" },
      targets: { type: "string" },
      baseline: { type: "string" },
      candidate: { type: "string" },
      "history-mode": { type: "string" },
      stage: { type: "string" },
      mode: { type: "string" },
      provenance: { type: "string" },
      repo: { type: "string" },
      ecosystem: { type: "string" },
      holdout: { type: "string" },
      seed: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean" }
    }
  })

  if (values.stage !== undefined && !VALID_STAGES.has(values.stage)) {
    throw new Error(`Unknown stage "${values.stage}". Expected agent, local, draft, pr, merge or release.`)
  }
  if (values.mode !== undefined && !VALID_MODES.has(values.mode)) {
    throw new Error(`Unknown mode "${values.mode}". Expected off, prioritize, shadow or select.`)
  }
  if (values.scope !== undefined && !VALID_SCOPES.has(values.scope)) {
    throw new Error(`Unknown scope "${values.scope}". Expected fast or full.`)
  }
  if (values["history-mode"] !== undefined && !VALID_HISTORY_MODES.has(values["history-mode"])) {
    throw new Error(`Unknown history mode "${values["history-mode"]}". Expected streaming or frozen.`)
  }
  if (
    (values.data !== undefined || values.baseline !== undefined || values.candidate !== undefined) &&
    values.provenance?.startsWith("real-")
  ) {
    throw new Error("Imported files cannot claim local or production provenance.")
  }
  if (values.provenance !== undefined && !VALID_PROVENANCES.has(values.provenance)) {
    throw new Error(`Unknown provenance "${values.provenance}".`)
  }
  const threshold = values.threshold === undefined ? undefined : Number(values.threshold)
  if (
    threshold !== undefined &&
    (!values.threshold?.trim() || !Number.isFinite(threshold) || threshold < 0 || threshold > 1)
  ) {
    throw new Error("Expected --threshold to be a number between 0 and 1.")
  }
  if (
    subcommand !== "bun" && subcommand !== "jest" &&
    (values.model !== undefined || threshold !== undefined || values.run || values.audit || values["package-scripts"])
  ) {
    throw new Error("File selection flags require predict bun or predict jest.")
  }
  if (subcommand !== "blood" && (values.changed || values.trace || values.profile !== undefined)) {
    throw new Error("Use --changed, --profile and --trace with predict blood.")
  }
  if (subcommand === "blood") {
    if (
      values.data !== undefined &&
      (values.trace || values.changed || values.commit !== undefined || values.baseline !== undefined ||
        values.base !== undefined || values.profile !== undefined)
    ) {
      throw new Error("Use --data for a collected Blood report or supply live collection options.")
    }
    if (values.base !== undefined && (values.base.startsWith("-") || !values.base || values.changed)) {
      throw new Error("Choose one Blood change source, --base REF or repeated --changed FILE.")
    }
    if (values.commit !== undefined && !values.changed) {
      throw new Error("Use --commit with explicit --changed paths.")
    }
  }
  if (values["test-list"] !== undefined && subcommand !== "jest") throw new Error("Use --test-list with predict jest.")
  if (subcommand === "jest") {
    if (values["package-scripts"] || values.targets !== undefined) {
      throw new Error("Jest uses its own test list. Omit --package-scripts and --targets.")
    }
    if (!values["test-list"] && !values.run) {
      throw new Error("Preview with --test-list FILE from jest --listTests --json or use --run for local discovery.")
    }
  }
  if (values.model !== undefined && (!values.model.trim() || threshold === undefined)) {
    throw new Error("Supply --model FILE with its --threshold.")
  }
  if (values.audit && !values.run) throw new Error("Use --audit with --run to check the skipped files.")
  const holdout = values.holdout === undefined ? undefined : Number(values.holdout)
  if (holdout !== undefined && (!Number.isFinite(holdout) || holdout <= 0 || holdout >= 1)) {
    throw new Error("Expected --holdout to be a number between 0 and 1.")
  }
  const seed = values.seed === undefined ? undefined : Number(values.seed)
  if (seed !== undefined && !Number.isSafeInteger(seed)) {
    throw new Error("Expected --seed to be an integer.")
  }
  const maxFastRepos = values["max-fast-repos"] === undefined ? undefined : Number(values["max-fast-repos"])
  if (maxFastRepos !== undefined && (!Number.isSafeInteger(maxFastRepos) || maxFastRepos < 1)) {
    throw new Error("Expected --max-fast-repos to be a positive integer.")
  }
  const maxFastRuns = values["max-fast-runs"] === undefined ? undefined : Number(values["max-fast-runs"])
  if (maxFastRuns !== undefined && (!Number.isSafeInteger(maxFastRuns) || maxFastRuns < 2)) {
    throw new Error("Expected --max-fast-runs to be an integer >= 2.")
  }
  const splitCsv = (raw: string | undefined): ReadonlyArray<string> | undefined =>
    raw === undefined ? undefined : raw.split(",").map((item) => item.trim()).filter((item) => item !== "")

  return {
    subcommand,
    dir: values.dir,
    data: values.data,
    out: values.out,
    exclusionsOut: values["exclusions-out"],
    corpus: values.corpus,
    scope: values.scope as BenchmarkScope | undefined,
    repos: splitCsv(values.repos),
    criticalTargets: splitCsv(values["critical-targets"]),
    maxFastRepos,
    maxFastRuns,
    ...(subcommand === "bun" || subcommand === "jest" ?
      {
        testList: values["test-list"],
        model: values.model,
        threshold,
        run: values.run,
        audit: values.audit,
        packageScripts: values["package-scripts"]
      } :
      {}),
    ...(subcommand === "blood" ? { changed: values.changed, trace: values.trace, profile: values.profile } : {}),
    base: values.base,
    commit: values.commit,
    repoDir: values["repo-dir"],
    targetIndex: values["target-index"],
    targetIndexDir: values["target-index-dir"],
    targets: splitCsv(values.targets),
    baseline: values.baseline,
    candidate: values.candidate,
    historyMode: values["history-mode"] as "streaming" | "frozen" | undefined,
    stage: values.stage as Stage | undefined,
    mode: values.mode as PredictiveMode | undefined,
    provenance: values.provenance as DatasetProvenance | undefined,
    repo: values.repo,
    ecosystem: values.ecosystem,
    holdout,
    seed,
    json: values.json === true,
    help: values.help === true
  }
}
