/**
 * The committed baseline of an offline seeded-bug run, and the drift report
 * that gates a re-run against it.
 *
 * The baseline is what `run.ts` writes with `--update` and reads on every
 * other run. It exists so a pipeline change that moves a score is loud: a red
 * gate means diff ingestion, fan-out, scoping, anchoring, de-duplication, or
 * the scorer moved, not that a model had a bad day.
 *
 * @since 1.0.0
 */
import { Schema } from "effect";
import { type PlantedBugLabel, type SeededBugLabel, SeededBugSeverity } from "./labels.ts";
import type { CorpusScore, MatchedFinding } from "./score.ts";

/** One fixture's run, reduced to the fields the baseline records. */
export interface FixtureOutcome {
  fixture: string;
  status: string;
}

/**
 * One planted bug's recorded outcome.
 *
 * The counts alone cannot see a finding that slid within the match tolerance
 * or one that kept its line and dropped from critical to info, so the anchor
 * records where the run put the finding and how it graded it.
 *
 * @since 1.0.0
 * @category schemas
 */
export const BaselineAnchor = Schema.Struct({
  /** The file the planted bug lives in. */
  path: Schema.String,
  /** The line the planted bug lives on. */
  line: Schema.Int,
  /** The first line the matched finding covers, or `null` when it was missed. */
  anchoredLine: Schema.NullOr(Schema.Int),
  /** The severity the matched finding assigned, or `null` when it was missed. */
  severity: Schema.NullOr(SeededBugSeverity),
  /** The severity the label expects. */
  expectedSeverity: SeededBugSeverity,
});

/**
 * One finding that matched no planted bug.
 *
 * @since 1.0.0
 * @category schemas
 */
export const BaselineFalsePositive = Schema.Struct({
  path: Schema.String,
  /** The first line the finding covers, or `null` when it names none. */
  line: Schema.NullOr(Schema.Int),
  severity: SeededBugSeverity,
  category: Schema.String,
});

/**
 * One fixture's recorded outcome: what a re-run has to reproduce.
 *
 * @since 1.0.0
 * @category schemas
 */
export const BaselineRecord = Schema.Struct({
  fixture: Schema.String,
  status: Schema.String,
  matches: Schema.Int,
  falsePositives: Schema.Array(BaselineFalsePositive),
  falseNegatives: Schema.Int,
  anchors: Schema.Array(BaselineAnchor),
});

/**
 * The decoded record.
 *
 * @since 1.0.0
 * @category models
 */
export type BaselineRecord = typeof BaselineRecord.Type;

/**
 * The shape {@link baselineFrom} writes.
 *
 * Version 1 recorded only status and counts. Version 2 added {@link
 * BaselineAnchor}. Version 3 records each false positive instead of counting
 * them. {@link decodeBaseline} refuses an older baseline rather than comparing
 * it against a narrower gate.
 *
 * @since 1.0.0
 * @category constants
 */
export const BASELINE_VERSION = 3;

/**
 * Every fixture's recorded outcome.
 *
 * @since 1.0.0
 * @category schemas
 */
export const Baseline = Schema.Struct({
  version: Schema.Literal(BASELINE_VERSION),
  reviewer: Schema.Literal("deterministic"),
  records: Schema.Array(BaselineRecord),
});

/**
 * The decoded baseline.
 *
 * @since 1.0.0
 * @category models
 */
export type Baseline = typeof Baseline.Type;

const decode = Schema.decodeUnknownSync(Baseline, { onExcessProperty: "error" });

/**
 * Reads a committed baseline. Throws when `text` is not one, or is an older
 * version: a gate that cannot read its baseline has not decided anything.
 *
 * @since 1.0.0
 * @category constructors
 */
export function decodeBaseline(text: string): Baseline {
  const parsed: unknown = JSON.parse(text);
  const version = typeof parsed === "object" && parsed !== null && "version" in parsed ? parsed.version : undefined;
  if (typeof version === "number" && version !== BASELINE_VERSION) {
    throw new Error(`baseline version ${version}, expected ${BASELINE_VERSION}: re-record with --update`);
  }
  return decode(parsed);
}

/**
 * Reduces a run to the record the gate compares.
 *
 * @since 1.0.0
 * @category constructors
 */
export function baselineFrom(
  labels: readonly PlantedBugLabel[],
  runs: readonly FixtureOutcome[],
  score: CorpusScore,
): Baseline {
  const byFixture = new Map(score.fixtures.map((fixture) => [fixture.fixture, fixture]));
  const plantedByFixture = new Map<string, SeededBugLabel[]>();
  for (const label of labels) {
    if (label.clean) continue;
    plantedByFixture.set(label.fixture, [...(plantedByFixture.get(label.fixture) ?? []), label]);
  }
  const matchByLabel = new Map<SeededBugLabel, MatchedFinding>(
    score.matches.map((match) => [match.label, match]),
  );
  return {
    version: BASELINE_VERSION,
    reviewer: "deterministic",
    records: runs
      .map((fixtureRun) => {
        const scored = byFixture.get(fixtureRun.fixture);
        return {
          fixture: fixtureRun.fixture,
          status: fixtureRun.status,
          matches: scored?.matches ?? 0,
          falsePositives: (scored?.unmatched ?? []).map((finding) => ({
            path: finding.path,
            line: finding.startLine || finding.endLine || null,
            severity: finding.severity,
            category: finding.category ?? "other",
          })),
          falseNegatives: scored?.falseNegatives ?? 0,
          anchors: (plantedByFixture.get(fixtureRun.fixture) ?? []).map((label) => {
            const match = matchByLabel.get(label);
            return {
              path: label.file,
              line: label.line,
              anchoredLine: match?.findingLine ?? null,
              severity: match?.finding.severity ?? null,
              expectedSeverity: label.severity,
            };
          }),
        };
      })
      .sort((left, right) => left.fixture.localeCompare(right.fixture)),
  };
}

/**
 * Every way this run disagrees with the baseline, in report order.
 *
 * @since 1.0.0
 * @category combinators
 */
export function drift(baseline: Baseline, current: Baseline): string[] {
  const expected = new Map(baseline.records.map((record) => [record.fixture, record]));
  const out: string[] = [];
  for (const record of current.records) {
    const was = expected.get(record.fixture);
    if (was === undefined) {
      out.push(`${record.fixture}: not in the baseline`);
      continue;
    }
    expected.delete(record.fixture);
    if (record.status !== was.status) out.push(`${record.fixture}: status ${was.status} -> ${record.status}`);
    // Fewer matches or more false positives is a regression. The reverse is an
    // improvement, and an improvement still has to be recorded on purpose.
    if (record.matches !== was.matches) {
      out.push(`${record.fixture}: matched bugs ${was.matches} -> ${record.matches}`);
    }
    for (const gone of without(was.falsePositives, record.falsePositives)) {
      out.push(`${record.fixture}: false positive gone: ${gone}`);
    }
    for (const added of without(record.falsePositives, was.falsePositives)) {
      out.push(`${record.fixture}: new false positive: ${added}`);
    }
    if (record.falseNegatives !== was.falseNegatives) {
      out.push(`${record.fixture}: missed bugs ${was.falseNegatives} -> ${record.falseNegatives}`);
    }
    out.push(...anchorDrift(record, was));
  }
  for (const fixture of expected.keys()) out.push(`${fixture}: in the baseline but not in this run`);
  return out;
}

/** The findings in `left` that `right` does not hold, counting repeats, one line each. */
function without(left: BaselineRecord["falsePositives"], right: BaselineRecord["falsePositives"]): string[] {
  const describe = (finding: BaselineRecord["falsePositives"][number]) =>
    `${finding.path}:${finding.line ?? "?"} ${finding.severity} ${finding.category}`;
  const spare = right.map(describe);
  return left.map(describe).filter((finding) => {
    const index = spare.indexOf(finding);
    if (index >= 0) spare.splice(index, 1);
    return index < 0;
  });
}

function describeLine(line: number | null): string {
  return line == null ? "missed" : String(line);
}

function describeSeverity(severity: SeededBugSeverity | null): string {
  return severity ?? "missed";
}

/** Where this fixture's findings landed and how they graded, against the record. */
function anchorDrift(record: BaselineRecord, was: BaselineRecord): string[] {
  const out: string[] = [];
  if (record.anchors.length !== was.anchors.length) {
    out.push(`${record.fixture}: planted bugs ${was.anchors.length} -> ${record.anchors.length}`);
    return out;
  }
  for (let index = 0; index < record.anchors.length; index += 1) {
    const now = record.anchors[index];
    const before = was.anchors[index];
    const bug = `${before.path}:${before.line}`;
    if (now.path !== before.path || now.line !== before.line) {
      out.push(`${record.fixture}: planted bug ${bug} -> ${now.path}:${now.line}`);
      continue;
    }
    if (now.expectedSeverity !== before.expectedSeverity) {
      out.push(`${record.fixture}: ${bug} labelled severity ${before.expectedSeverity} -> ${now.expectedSeverity}`);
    }
    if (now.anchoredLine !== before.anchoredLine) {
      out.push(
        `${record.fixture}: ${bug} anchored at ${describeLine(before.anchoredLine)} -> ${describeLine(now.anchoredLine)}`,
      );
    }
    if (now.severity !== before.severity) {
      out.push(
        `${record.fixture}: ${bug} severity ${describeSeverity(before.severity)} -> ${describeSeverity(now.severity)}`,
      );
    }
  }
  return out;
}
