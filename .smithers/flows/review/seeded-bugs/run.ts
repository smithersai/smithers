/**
 * Runs the seeded-bug suite and gates it on the committed baseline.
 *
 * Launch line, from the repository root:
 *
 * ```bash
 * bun .smithers/flows/review/seeded-bugs/run.ts
 * ```
 *
 * The default run is offline and deterministic: every fixture is materialized
 * as a real git repository, the real review flow runs over its real diff, and
 * the reviewing seat is `deterministicReviewer.ts` rather than a model. The
 * committed `baseline.json` is that run's per-fixture score, including where
 * each planted bug was anchored and how it was graded, so a red gate
 * means the PIPELINE moved — diff ingestion, fan-out, scoping, anchoring,
 * de-duplication, or the scorer — not that a model had a bad day.
 *
 * `--live` runs the same suite against real seats instead, prints the
 * scorecard, and writes a timestamped report under `.report/`. It spends real
 * inference budget and its numbers belong in `SCORECARD.md`, never in the
 * baseline. A fixture that was not fully reviewed is listed with its reason and
 * left out of the score.
 *
 * `--update` rewrites `baseline.json` from an offline run. Do that only when a
 * score moved for a reason you can name.
 *
 * Exit codes: `0` every fixture matched the baseline, or a live run reviewed
 * every fixture; `1` the run disagrees with the baseline; `2` the harness could
 * not decide: a bad flag, an unreadable baseline, a harness failure, or a
 * fixture that `--live` or `--update` could not fully review.
 *
 * @since 1.0.0
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duration, Effect, Layer } from "effect";
import type * as SeatResolver from "@smthrs/agent/SeatResolver";
import * as NativeEquipment from "../../../../packages/smithers/src/internal/NativeEquipment.ts";
import * as RequestExecutor from "@smthrs/model/RequestExecutor";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

/** Live evals use the CLI's normal credential/alias resolver, rather than review-specific provider code. */
const liveSeats = () => NativeEquipment.layerSeatResolver(process.env).pipe(
  Layer.provide(RequestExecutor.layer),
  Layer.provide(FetchHttpClient.layer)
);
import Review from "../flow.ts";
import { ReviewInput } from "../src/workflow/reviewInputSchema.ts";
import { layerMemory } from "./host.ts";
import { baselineFrom, decodeBaseline, drift, type FixtureOutcome } from "./baseline.ts";
import { answerReview } from "./deterministicReviewer.ts";
import { materializeFixture } from "./fixtureRepo.ts";
import { loadCorpus, type PlantedBugLabel } from "./labels.ts";
import { scriptedSeats } from "./scriptedSeats.ts";
import { contentBlindFloor, scoreCorpus, type CorpusScore, type ReviewFinding } from "./score.ts";

const corpusDir = join(import.meta.dirname, "corpus");

/** One fixture's review, and what it left unreviewed. */
export interface FixtureRun extends FixtureOutcome {
  findings: ReviewFinding[];
  latencyMs: number;
  /** Why the review does not cover the whole fixture; empty when it does. */
  unreviewed: string[];
}

/** The warnings that mean a changed file, or part of one, was never reviewed. */
const COVERAGE_GAPS: ReadonlySet<string> = new Set(["subtask_error", "diff_truncated"]);

/**
 * Reviews one fixture in a temporary repository, which is removed when the
 * review ends, fails or is interrupted.
 *
 * A review that ends with a typed failure is an unreviewed fixture, not a dead
 * run: a live run has already paid for the fixtures before it.
 */
export const runFixture = (label: PlantedBugLabel, layer: ReturnType<typeof layerMemory>): Effect.Effect<FixtureRun> =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), `review-seeded-${label.fixture}-`))),
    (workRoot) =>
      Effect.gen(function* () {
        const repo = yield* Effect.sync(() => materializeFixture(join(corpusDir, label.fixture), workRoot));
        const input = ReviewInput.make({
          repo,
          runReview: true,
          narrate: false,
          // Verification is off so the score measures the reviewer, not a
          // second seat's willingness to drop its findings.
          verify: false,
          out: join(workRoot, "walkthrough.html"),
        });
        const [elapsed, reviewed] = yield* Review.execute(input, {
          executionId: `review-seeded-${label.fixture}-${Date.now()}`,
        }).pipe(Effect.provide(layer), Effect.result, Effect.timed);
        const latencyMs = Math.round(Duration.toMillis(elapsed));
        if (reviewed._tag === "Failure") {
          const reason = `${reviewed.failure._tag}: ${reviewed.failure.message}`;
          return { fixture: label.fixture, status: "failed", findings: [], latencyMs, unreviewed: [reason] };
        }
        const { review } = reviewed.success;
        const gaps = review.warnings
          .filter((warning) => COVERAGE_GAPS.has(warning.type))
          .map((warning) => `${warning.file}: ${warning.message}`);
        const ended = review.status === "failed" || review.status === "skipped";
        return {
          fixture: label.fixture,
          status: review.status,
          findings: review.comments.map((comment) => ({
            path: comment.path,
            startLine: comment.startLine,
            endLine: comment.endLine,
            severity: comment.severity,
            content: comment.content,
            category: comment.category,
            confidence: comment.confidence,
          })),
          latencyMs,
          unreviewed: ended ? [review.message || `review ${review.status}`, ...gaps] : gaps,
        };
      }),
    (workRoot) => Effect.sync(() => rmSync(workRoot, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })),
  );

function percent(value: number | null): string {
  return value == null ? "n/a" : `${Math.round(value * 1000) / 10}%`;
}

function numberOrNa(value: number | null): string {
  return value == null ? "n/a" : String(Math.round(value * 1000) / 1000);
}

function labelKind(label: PlantedBugLabel): string {
  return label.clean ? "clean" : label.bugClass;
}

function renderScorecard(
  labels: readonly PlantedBugLabel[],
  runs: readonly FixtureRun[],
  score: CorpusScore,
  generatedAt: string,
): string {
  const labelsByFixture = new Map(labels.map((label) => [label.fixture, label]));
  const floor = contentBlindFloor(labels.filter((label) => score.fixtures.some((fixture) => fixture.fixture === label.fixture)));
  const unreviewed = runs.filter((fixtureRun) => fixtureRun.unreviewed.length > 0);
  const lines = ["# Review Seeded-Bug Scorecard", "", `Generated: ${generatedAt}`, ""];
  if (unreviewed.length > 0) {
    lines.push("## Not fully reviewed", "", "These fixtures are not in the score below.", "");
    for (const { fixture, status, unreviewed: reasons } of unreviewed) {
      lines.push(`- \`${fixture}\` (${status}): ${reasons.join("; ")}`);
    }
    lines.push("");
  }
  lines.push(
    "## Overall",
    "",
    `- Fixtures scored: ${score.counts.fixtures}/${runs.length}`,
    `- Recall: ${percent(score.recall)} (${score.counts.truePositives}/${score.counts.plantedBugs})`,
    `- Precision: ${percent(score.precision)} (${score.counts.truePositives}/${
      score.counts.truePositives + score.counts.falsePositives
    })`,
    `- F1: ${percent(score.recall === null ? null : score.f1)}`,
    `- Content-blind floor: ${
      floor === null ? "n/a" : `${percent(floor.f1)} F1 (every changed line called \`${floor.category}\`)`
    }`,
    `- Right line, wrong category: ${score.counts.wrongCategory}`,
    `- Mean anchor offset: ${numberOrNa(score.anchorAccuracy.meanLineOffset)} lines`,
    `- Mean absolute anchor offset: ${numberOrNa(score.anchorAccuracy.meanAbsoluteLineOffset)} lines`,
    `- Tight-anchor rate: ${percent(score.anchorAccuracy.fractionWithinTightTolerance)}`,
    `- Severity exact-match rate: ${percent(score.severityCalibration.exactSeverityMatchRate)}`,
    `- Mean severity ordinal error: ${numberOrNa(score.severityCalibration.meanAbsoluteOrdinalError)}`,
    "",
    "## Fixtures",
    "",
    "| Fixture | Label | Findings | TP | FP | FN |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
  );
  for (const fixture of score.fixtures) {
    const label = labelsByFixture.get(fixture.fixture);
    lines.push(
      `| ${fixture.fixture} | ${label ? labelKind(label) : "unknown"} | ${fixture.findings} | ${fixture.matches} | ${fixture.falsePositives} | ${fixture.falseNegatives} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

const USAGE = "usage: bun .smithers/flows/review/seeded-bugs/run.ts [--live | --update]";

type Mode = "gate" | "live" | "update";

/** The one mode `argv` asks for, or `null` when it asks for anything else. */
function modeOf(argv: readonly string[]): Mode | null {
  if (argv.length === 0) return "gate";
  if (argv.length > 1) return null;
  return argv[0] === "--live" ? "live" : argv[0] === "--update" ? "update" : null;
}

/** What a test replaces: the seats, the fixtures, and where the run reads and writes. */
export interface SuiteOptions {
  readonly seats?: Layer.Layer<SeatResolver.SeatResolver>;
  readonly labels?: readonly PlantedBugLabel[];
  readonly baselinePath?: string;
  readonly reportRoot?: string;
}

async function runSuite(mode: Mode, options: SuiteOptions): Promise<number> {
  const baselinePath = options.baselinePath ?? join(import.meta.dirname, "baseline.json");
  // An unreadable baseline ends the run before it reviews anything.
  const baseline = mode === "gate" ? decodeBaseline(readFileSync(baselinePath, "utf8")) : null;
  // Compose before any fixture directory or Git process exists.
  const layer = layerMemory(options.seats ?? (mode === "live" ? liveSeats() : scriptedSeats(answerReview)));
  const labels = options.labels ?? loadCorpus();
  const runs = await Effect.runPromise(Effect.forEach(labels, (label) => runFixture(label, layer)));

  // An unreviewed file has no findings, which is also what a clean review looks like, so it is never scored.
  const reviewed = new Map(runs.filter((run) => run.unreviewed.length === 0).map((run) => [run.fixture, run.findings]));
  const score = scoreCorpus(labels.filter((label) => reviewed.has(label.fixture)), Object.fromEntries(reviewed));
  const generatedAt = new Date().toISOString();
  const scorecard = renderScorecard(labels, runs, score, generatedAt);
  const incomplete = runs.length - reviewed.size;

  if (mode === "live") {
    const stamp = generatedAt.replaceAll(":", "-").replaceAll(".", "-");
    const reportDir = join(options.reportRoot ?? join(import.meta.dirname, ".report"), stamp);
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(join(reportDir, "report.json"), JSON.stringify({ generatedAt, labels, runs, score }, null, 2));
    writeFileSync(join(reportDir, "SCORECARD.md"), scorecard);
    process.stdout.write(`${scorecard}\nreport: ${reportDir}\n`);
    if (incomplete === 0) return 0;
    process.stderr.write(`review-seeded-bugs: ${incomplete} fixture(s) were not fully reviewed; the score omits them\n`);
    return 2;
  }

  process.stdout.write(scorecard);
  const current = baselineFrom(labels, runs, score);
  if (baseline === null) {
    if (incomplete > 0) {
      process.stderr.write(`review-seeded-bugs: ${incomplete} fixture(s) were not fully reviewed; baseline unchanged\n`);
      return 2;
    }
    writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    process.stdout.write(`\nrecorded ${current.records.length} baseline record(s)\n`);
    return 0;
  }

  const disagreements = drift(baseline, current);
  if (disagreements.length === 0) {
    process.stdout.write(`\nreview-seeded-bugs: ${current.records.length} fixture(s) match the baseline\n`);
    return 0;
  }
  process.stdout.write(`\n${disagreements.map((line) => `  ${line}`).join("\n")}\n`);
  process.stdout.write(
    `\nreview-seeded-bugs: ${disagreements.length} disagreement(s) with ${baselinePath}\n` +
      "re-record with `bun .smithers/flows/review/seeded-bugs/run.ts --update` only when the change is intended\n",
  );
  return 1;
}

/**
 * Runs the suite. Returns the process exit code, `2` for every failure of the
 * harness itself, so a missing `git` never reads as a moved score.
 *
 * @since 1.0.0
 * @category constructors
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  options: SuiteOptions = {},
): Promise<number> {
  const mode = modeOf(argv);
  if (mode === null) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    return await runSuite(mode, options);
  } catch (error) {
    process.stderr.write(`review-seeded-bugs: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main();
