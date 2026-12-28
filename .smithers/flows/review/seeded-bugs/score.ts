import type { PlantedBugLabel, SeededBugCategory, SeededBugLabel, SeededBugSeverity } from "./labels.ts";

export type ReviewFinding = {
  path: string;
  startLine?: number;
  endLine?: number;
  severity: SeededBugSeverity;
  content?: string;
  category?: string;
  confidence?: string;
};

export type MatchedFinding = {
  label: SeededBugLabel;
  labelIndex: number;
  finding: ReviewFinding;
  findingIndex: number;
  /** The first line the finding covers. */
  findingLine: number;
  /** Signed distance from the label to the nearest line the finding covers; 0 when it covers the label. */
  lineOffset: number;
  absoluteLineOffset: number;
};

export type MatchFindingsResult = {
  matches: MatchedFinding[];
  unmatchedLabelIndexes: number[];
  unmatchedFindingIndexes: number[];
  /** Unmatched findings on a planted line that name another category: the right place, the wrong defect. */
  wrongCategoryFindingIndexes: number[];
};

export type ScoreCorpusOptions = {
  matchTolerance?: number;
  tightTolerance?: number;
};

export type FixtureScore = {
  fixture: string;
  clean: boolean;
  plantedBugs: number;
  findings: number;
  matches: number;
  falsePositives: number;
  falseNegatives: number;
  /** The findings counted in `falsePositives`. */
  unmatched: ReviewFinding[];
};

export type CorpusScore = {
  counts: {
    fixtures: number;
    plantedBugs: number;
    cleanControls: number;
    findings: number;
    truePositives: number;
    falsePositives: number;
    falseNegatives: number;
    unknownFixtureFindings: number;
    /** False positives that sit on a planted line under another category. */
    wrongCategory: number;
  };
  /** `null` when the scored labels plant nothing. */
  recall: number | null;
  /** `null` when there are no findings to be right or wrong. */
  precision: number | null;
  /**
   * Harmonic mean of precision and recall: the single rank metric for
   * comparing reviewers, since precision alone rewards silence and recall
   * alone rewards spraying findings at every line. A `null` side counts as
   * `1`, so a clean control with no findings scores `1`; `0` when both are `0`.
   * Compare it with {@link contentBlindFloor}, not with zero.
   */
  f1: number;
  anchorAccuracy: {
    matchedFindings: number;
    tightTolerance: number;
    meanLineOffset: number | null;
    meanAbsoluteLineOffset: number | null;
    fractionWithinTightTolerance: number | null;
  };
  severityCalibration: {
    matchedFindings: number;
    exactSeverityMatchRate: number | null;
    meanAbsoluteOrdinalError: number | null;
  };
  fixtures: FixtureScore[];
  matches: MatchedFinding[];
};

const severityOrdinal: Record<SeededBugSeverity, number> = {
  info: 0,
  minor: 1,
  major: 2,
  critical: 3,
};

function normalizePath(path: string): string {
  let normalized = path.replaceAll("\\", "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized;
}

/** The lines a finding covers, or `null` when it names none. */
function findingRange(finding: ReviewFinding): { start: number; end: number } | null {
  const named = [finding.startLine, finding.endLine].filter((line) => line !== undefined && line > 0) as number[];
  if (named.length === 0) return null;
  return { start: named[0], end: Math.max(...named) };
}

/** Signed distance from `line` to the nearest line of `range`: 0 inside it. */
function offsetFrom(range: { start: number; end: number }, line: number): number {
  if (line < range.start) return range.start - line;
  if (line > range.end) return range.end - line;
  return 0;
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * Pairs findings with planted bugs, nearest first.
 *
 * A finding matches when it names the bug's file and category and covers a
 * line within `tolerance` of it. The category is required because a diff
 * already shows which lines changed: without it, one remark on every changed
 * line outscores a reviewer that understood the change. A range wider than the
 * tolerance window is not an anchor, so a whole-file finding matches nothing.
 */
export function matchFindings(
  labels: readonly PlantedBugLabel[],
  findings: readonly ReviewFinding[],
  tolerance = 3,
): MatchFindingsResult {
  const bugLabels = labels
    .map((label, index) => ({ label, index }))
    .filter((entry): entry is { label: SeededBugLabel; index: number } => !entry.label.clean);
  const candidates: MatchedFinding[] = [];
  const wrongCategory = new Set<number>();

  for (const { label, index: labelIndex } of bugLabels) {
    const labelPath = normalizePath(label.file);
    for (let findingIndex = 0; findingIndex < findings.length; findingIndex += 1) {
      const finding = findings[findingIndex];
      const range = findingRange(finding);
      if (range === null || range.end - range.start > 2 * tolerance) continue;
      if (normalizePath(finding.path) !== labelPath) continue;
      const lineOffset = offsetFrom(range, label.line);
      const absoluteLineOffset = Math.abs(lineOffset);
      if (absoluteLineOffset > tolerance) continue;
      if (finding.category !== label.category) {
        wrongCategory.add(findingIndex);
        continue;
      }
      candidates.push({
        label,
        labelIndex,
        finding,
        findingIndex,
        findingLine: range.start,
        lineOffset,
        absoluteLineOffset,
      });
    }
  }

  candidates.sort(
    (a, b) =>
      a.absoluteLineOffset - b.absoluteLineOffset ||
      a.findingIndex - b.findingIndex ||
      a.labelIndex - b.labelIndex,
  );

  const usedLabels = new Set<number>();
  const usedFindings = new Set<number>();
  const matches: MatchedFinding[] = [];
  for (const candidate of candidates) {
    if (usedLabels.has(candidate.labelIndex) || usedFindings.has(candidate.findingIndex)) continue;
    usedLabels.add(candidate.labelIndex);
    usedFindings.add(candidate.findingIndex);
    matches.push(candidate);
  }

  matches.sort((a, b) => a.labelIndex - b.labelIndex);

  return {
    matches,
    unmatchedLabelIndexes: bugLabels.map((entry) => entry.index).filter((index) => !usedLabels.has(index)),
    unmatchedFindingIndexes: findings.map((_, index) => index).filter((index) => !usedFindings.has(index)),
    wrongCategoryFindingIndexes: [...wrongCategory].filter((index) => !usedFindings.has(index)),
  };
}

/**
 * The best F1 available to a reviewer that knows where a change is and nothing
 * about it: one finding on the right line of every fixture, all in the one
 * category that pays most. A score near this floor shows no understanding.
 *
 * `null` when the labels plant nothing.
 */
export function contentBlindFloor(
  labels: readonly PlantedBugLabel[],
): { category: SeededBugCategory; f1: number } | null {
  const planted = labels.filter((label): label is SeededBugLabel => !label.clean);
  const byCategory = new Map<SeededBugCategory, number>();
  for (const { category } of planted) byCategory.set(category, (byCategory.get(category) ?? 0) + 1);
  const [best] = [...byCategory].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (best === undefined) return null;
  return { category: best[0], f1: (2 * best[1]) / (planted.length + labels.length) };
}

export function scoreCorpus(
  labels: readonly PlantedBugLabel[],
  findingsByFixture: Readonly<Record<string, readonly ReviewFinding[]>>,
  options: ScoreCorpusOptions = {},
): CorpusScore {
  const matchTolerance = options.matchTolerance ?? 3;
  const tightTolerance = options.tightTolerance ?? 1;
  const labelsByFixture = new Map<string, PlantedBugLabel[]>();
  for (const label of labels) {
    labelsByFixture.set(label.fixture, [...(labelsByFixture.get(label.fixture) ?? []), label]);
  }

  const fixtureNames = new Set([...labelsByFixture.keys(), ...Object.keys(findingsByFixture)]);
  const fixtures: FixtureScore[] = [];
  const allMatches: MatchedFinding[] = [];
  let findings = 0;
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let unknownFixtureFindings = 0;
  let wrongCategory = 0;

  for (const fixture of [...fixtureNames].sort((a, b) => a.localeCompare(b))) {
    const fixtureLabels = labelsByFixture.get(fixture) ?? [];
    const fixtureFindings = findingsByFixture[fixture] ?? [];
    findings += fixtureFindings.length;

    if (fixtureLabels.length === 0) {
      falsePositives += fixtureFindings.length;
      unknownFixtureFindings += fixtureFindings.length;
      fixtures.push({
        fixture,
        clean: false,
        plantedBugs: 0,
        findings: fixtureFindings.length,
        matches: 0,
        falsePositives: fixtureFindings.length,
        falseNegatives: 0,
        unmatched: [...fixtureFindings],
      });
      continue;
    }

    const bugCount = fixtureLabels.filter((label) => !label.clean).length;
    const clean = bugCount === 0;
    if (clean) {
      falsePositives += fixtureFindings.length;
      fixtures.push({
        fixture,
        clean: true,
        plantedBugs: 0,
        findings: fixtureFindings.length,
        matches: 0,
        falsePositives: fixtureFindings.length,
        falseNegatives: 0,
        unmatched: [...fixtureFindings],
      });
      continue;
    }

    const matched = matchFindings(fixtureLabels, fixtureFindings, matchTolerance);
    const fixtureFalsePositives = matched.unmatchedFindingIndexes.length;
    const fixtureFalseNegatives = matched.unmatchedLabelIndexes.length;
    truePositives += matched.matches.length;
    falsePositives += fixtureFalsePositives;
    falseNegatives += fixtureFalseNegatives;
    wrongCategory += matched.wrongCategoryFindingIndexes.length;
    allMatches.push(...matched.matches);
    fixtures.push({
      fixture,
      clean: false,
      plantedBugs: bugCount,
      findings: fixtureFindings.length,
      matches: matched.matches.length,
      falsePositives: fixtureFalsePositives,
      falseNegatives: fixtureFalseNegatives,
      unmatched: matched.unmatchedFindingIndexes.map((index) => fixtureFindings[index]),
    });
  }

  const plantedBugs = labels.filter((label) => !label.clean).length;
  const cleanControls = labels.filter((label) => label.clean).length;
  const precisionDenominator = truePositives + falsePositives;
  const lineOffsets = allMatches.map((match) => match.lineOffset);
  const absoluteLineOffsets = allMatches.map((match) => match.absoluteLineOffset);
  const severityErrors = allMatches.map((match) =>
    Math.abs(severityOrdinal[match.finding.severity] - severityOrdinal[match.label.severity]),
  );

  const recall = plantedBugs === 0 ? null : truePositives / plantedBugs;
  const precision = precisionDenominator === 0 ? null : truePositives / precisionDenominator;
  const [r, p] = [recall ?? 1, precision ?? 1];

  return {
    counts: {
      fixtures: labelsByFixture.size,
      plantedBugs,
      cleanControls,
      findings,
      truePositives,
      falsePositives,
      falseNegatives,
      unknownFixtureFindings,
      wrongCategory,
    },
    recall,
    precision,
    f1: p + r === 0 ? 0 : (2 * p * r) / (p + r),
    anchorAccuracy: {
      matchedFindings: allMatches.length,
      tightTolerance,
      meanLineOffset: mean(lineOffsets),
      meanAbsoluteLineOffset: mean(absoluteLineOffsets),
      fractionWithinTightTolerance:
        allMatches.length === 0
          ? null
          : allMatches.filter((match) => match.absoluteLineOffset <= tightTolerance).length / allMatches.length,
    },
    severityCalibration: {
      matchedFindings: allMatches.length,
      exactSeverityMatchRate:
        allMatches.length === 0 ? null : severityErrors.filter((error) => error === 0).length / allMatches.length,
      meanAbsoluteOrdinalError: mean(severityErrors),
    },
    fixtures,
    matches: allMatches,
  };
}
