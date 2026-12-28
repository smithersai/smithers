import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Baseline, baselineFrom, decodeBaseline, drift } from "./baseline.ts";
import { BUG_CLASSES, loadCorpus, type PlantedBugLabel, type SeededBugLabel } from "./labels.ts";
import { contentBlindFloor, scoreCorpus, type ReviewFinding } from "./score.ts";

const corpusDir = join(import.meta.dirname, "corpus");

function seededLabels(labels: readonly PlantedBugLabel[]): SeededBugLabel[] {
  return labels.filter((label): label is SeededBugLabel => !label.clean);
}

function lineCount(contents: string): number {
  const normalized = contents.replaceAll("\r\n", "\n");
  const withoutTrailingNewline = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return withoutTrailingNewline.length === 0 ? 0 : withoutTrailingNewline.split("\n").length;
}

function findingFor(label: SeededBugLabel, overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    path: label.file,
    content: label.description,
    startLine: label.line,
    endLine: label.line,
    severity: label.severity,
    category: label.category,
    confidence: "confirmed",
    ...overrides,
  };
}

function perfectFindings(labels: readonly PlantedBugLabel[]): Record<string, ReviewFinding[]> {
  return Object.fromEntries(seededLabels(labels).map((label) => [label.fixture, [findingFor(label)]]));
}

describe("review seeded-bug corpus", () => {
  test("labels point at real fixture files and cover every required bug class", () => {
    const labels = loadCorpus();
    const bugLabels = seededLabels(labels);
    const cleanLabels = labels.filter((label) => label.clean);

    for (const bugClass of BUG_CLASSES) {
      expect(bugLabels.filter((label) => label.bugClass === bugClass).length).toBeGreaterThanOrEqual(1);
    }
    expect(cleanLabels.length).toBeGreaterThanOrEqual(2);
    expect(labels.length).toBeGreaterThanOrEqual(15);
    expect(bugLabels.length).toBeGreaterThanOrEqual(12);
    expect(cleanLabels.length).toBeGreaterThanOrEqual(4);

    for (const label of labels) {
      const baseDir = join(corpusDir, label.fixture, "base");
      const headDir = join(corpusDir, label.fixture, "head");
      expect(existsSync(baseDir)).toBe(true);
      expect(existsSync(headDir)).toBe(true);

      if (label.clean) continue;

      const headFile = join(headDir, label.file);
      expect(existsSync(headFile)).toBe(true);
      const lines = lineCount(readFileSync(headFile, "utf8"));
      expect(label.line).toBeGreaterThanOrEqual(1);
      expect(label.line).toBeLessThanOrEqual(lines);
      // The planted line is part of the change, so a reviewer of the diff can see it.
      const baseFile = join(baseDir, label.file);
      const before = existsSync(baseFile) ? readFileSync(baseFile, "utf8").split("\n") : [];
      expect(before).not.toContain(readFileSync(headFile, "utf8").split("\n")[label.line - 1]);
    }
  });

  const seeded = { ...seededLabels(loadCorpus())[0], fixture: "f" };
  const clean = { fixture: "f", clean: true, description: "nothing planted" };
  const load = (label: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "review-seeded-labels-"));
    try {
      mkdirSync(join(dir, "f"));
      writeFileSync(join(dir, "f", "label.json"), JSON.stringify(label));
      return loadCorpus(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("accepts a planted and a clean label", () => {
    expect(load(seeded)).toEqual([seeded]);
    expect(load(clean)).toEqual([clean] as PlantedBugLabel[]);
  });

  test.each([
    ["a line of zero", { ...seeded, line: 0 }],
    ["a negative line", { ...seeded, line: -2 }],
    ["a fractional line", { ...seeded, line: 2.5 }],
    ["a path that leaves head/", { ...seeded, file: "../../etc/passwd" }],
    ["a path that leaves head/ midway", { ...seeded, file: "src/../../x.ts" }],
    ["an absolute path", { ...seeded, file: "/etc/passwd" }],
    ["a drive path", { ...seeded, file: "C:/x.ts" }],
    ["a backslash path", { ...seeded, file: "src\\x.ts" }],
    ["an empty path", { ...seeded, file: "" }],
    ["an unknown bug class", { ...seeded, bugClass: "typo" }],
    ["an unknown key", { ...seeded, lines: 4 }],
    ["a clean control that names a line", { ...clean, file: "src/a.ts", line: 3 }],
    ["another fixture's name", { ...clean, fixture: "g" }],
  ])("refuses a label with %s", (_, label) => {
    expect(() => load(label)).toThrow();
  });
});

describe("review seeded-bug scoring", () => {
  test("scores a perfect synthetic finding set as full recall and precision", () => {
    const labels = loadCorpus();
    const score = scoreCorpus(labels, perfectFindings(labels));

    expect(score.recall).toBe(1);
    expect(score.precision).toBe(1);
    expect(score.counts.truePositives).toBe(seededLabels(labels).length);
    expect(score.counts.falsePositives).toBe(0);
    expect(score.anchorAccuracy.meanLineOffset).toBe(0);
    expect(score.anchorAccuracy.meanAbsoluteLineOffset).toBe(0);
    expect(score.anchorAccuracy.fractionWithinTightTolerance).toBe(1);
    expect(score.severityCalibration.exactSeverityMatchRate).toBe(1);
    expect(score.severityCalibration.meanAbsoluteOrdinalError).toBe(0);
  });

  test("counts a finding on a clean control as a false positive", () => {
    const labels = loadCorpus();
    const findings = perfectFindings(labels);
    const cleanControl = labels.find((label) => label.clean);
    expect(cleanControl).toBeDefined();
    findings[cleanControl!.fixture] = [
      {
        path: "src/errors.ts",
        content: "Synthetic spurious clean-control finding.",
        startLine: 1,
        endLine: 1,
        severity: "minor",
        category: "correctness",
        confidence: "plausible",
      },
    ];

    const plantedCount = seededLabels(labels).length;
    const score = scoreCorpus(labels, findings);
    expect(score.recall).toBe(1);
    expect(score.precision).toBe(plantedCount / (plantedCount + 1));
    expect(score.counts.falsePositives).toBe(1);
    const precision = plantedCount / (plantedCount + 1);
    expect(score.f1).toBe((2 * precision) / (precision + 1));
  });

  test("reports F1 as the harmonic mean of precision and recall", () => {
    const labels = loadCorpus();
    expect(scoreCorpus(labels, perfectFindings(labels)).f1).toBe(1);

    // Silence has no precision to report, and F1 shows it found nothing.
    const silent = scoreCorpus(labels, {});
    expect(silent.precision).toBeNull();
    expect(silent.recall).toBe(0);
    expect(silent.f1).toBe(0);
  });

  test("scores a silent review of a clean control as perfect, with nothing to recall", () => {
    const clean = loadCorpus().filter((label) => label.clean);
    expect(scoreCorpus(clean, {})).toMatchObject({ recall: null, precision: null, f1: 1 });
  });

  test("a remark on every changed file that names no defect scores nothing", () => {
    const labels = loadCorpus();
    const everywhere = (finding: Partial<ReviewFinding>) =>
      Object.fromEntries(
        labels.map((label) => [
          label.fixture,
          [{ path: label.clean ? "src/a.ts" : label.file, startLine: 5, severity: "info" as const, ...finding }],
        ]),
      );
    const nit = scoreCorpus(labels, everywhere({ content: "nit", category: "other" }));
    expect(nit.f1).toBe(0);
    // Most fixtures are so short that line 5 is near the bug anyway; the scorer says so.
    expect(nit.counts.wrongCategory).toBeGreaterThan(seededLabels(labels).length / 2);

    // Naming the commonest category everywhere is the best such a reviewer can do.
    const floor = contentBlindFloor(labels)!;
    expect(floor.category).toBe("correctness");
    expect(floor.f1).toBeLessThan(0.5);
    expect(scoreCorpus(labels, everywhere({ category: "correctness" })).f1).toBeLessThanOrEqual(floor.f1);
    const blind = Object.fromEntries(
      labels.map((label) => [
        label.fixture,
        [label.clean ? { path: "src/a.ts", startLine: 1, severity: "major" as const } : findingFor(label, { category: "correctness" })],
      ]),
    );
    expect(scoreCorpus(labels, blind).f1).toBeCloseTo(floor.f1, 10);
  });

  test("has no content-blind floor without a planted bug", () => {
    expect(contentBlindFloor(loadCorpus().filter((label) => label.clean))).toBeNull();
  });

  describe("a finding that covers several lines", () => {
    const label = seededLabels(loadCorpus()).find((entry) => entry.fixture === "off-by-one-boundary")!;
    const scoreOf = (startLine: number, endLine: number) =>
      scoreCorpus([label], { [label.fixture]: [findingFor(label, { startLine, endLine })] });

    test.each([
      [label.line - 6, label.line, 0],
      [label.line - 2, label.line + 2, 0],
      [label.line - 6, label.line - 2, -2],
      [label.line + 3, label.line + 5, 3],
      [0, label.line, 0],
    ])("lines %d-%d match at offset %d", (start, end, offset) => {
      const score = scoreOf(start, end);
      expect(score.counts).toMatchObject({ truePositives: 1, falsePositives: 0, falseNegatives: 0 });
      expect(score.anchorAccuracy.meanLineOffset).toBe(offset);
    });

    test.each([
      ["wider than the match window", 1, label.line + 4],
      ["ending too early", 1, label.line - 4],
      ["starting too late", label.line + 4, label.line + 5],
      ["naming no line", 0, 0],
    ])("%s matches nothing", (_, start, end) => {
      expect(scoreOf(start, end).counts).toMatchObject({ truePositives: 0, falsePositives: 1, falseNegatives: 1 });
    });
  });

  test("keeps tolerant anchor matches but records tight-anchor accuracy", () => {
    const labels = loadCorpus();
    const bugLabels = seededLabels(labels);
    const findings = perfectFindings(labels);
    const shifted = bugLabels[0];
    findings[shifted.fixture] = [findingFor(shifted, { startLine: shifted.line + 2, endLine: shifted.line + 2 })];

    const score = scoreCorpus(labels, findings, { matchTolerance: 3, tightTolerance: 1 });
    expect(score.recall).toBe(1);
    expect(score.precision).toBe(1);
    expect(score.anchorAccuracy.meanLineOffset).toBe(2 / bugLabels.length);
    expect(score.anchorAccuracy.meanAbsoluteLineOffset).toBe(2 / bugLabels.length);
    expect(score.anchorAccuracy.fractionWithinTightTolerance).toBe((bugLabels.length - 1) / bugLabels.length);
  });

  test("measures severity calibration for matched findings", () => {
    const labels = loadCorpus();
    const bugLabels = seededLabels(labels);
    const findings = perfectFindings(labels);
    const changed = bugLabels.find((label) => label.severity === "major");
    expect(changed).toBeDefined();
    findings[changed!.fixture] = [findingFor(changed!, { severity: "info" })];

    const score = scoreCorpus(labels, findings);
    expect(score.recall).toBe(1);
    expect(score.precision).toBe(1);
    expect(score.severityCalibration.exactSeverityMatchRate).toBe((bugLabels.length - 1) / bugLabels.length);
    expect(score.severityCalibration.meanAbsoluteOrdinalError).toBe(2 / bugLabels.length);
  });
});

function successfulRuns(labels: readonly PlantedBugLabel[]): { fixture: string; status: string }[] {
  return labels.map((label) => ({ fixture: label.fixture, status: "success" }));
}

function committedBaseline(): Baseline {
  return decodeBaseline(readFileSync(join(import.meta.dirname, "baseline.json"), "utf8"));
}

describe("review seeded-bug baseline gate", () => {
  test("fails when anchors shift and severities downgrade without moving TP/FP/FN", () => {
    const labels = loadCorpus();
    const runs = successfulRuns(labels);
    const recorded = scoreCorpus(labels, perfectFindings(labels));
    const baseline = baselineFrom(labels, runs, recorded);

    // Every finding moves three lines, the outer edge of the match tolerance,
    // and drops to the lowest severity. The counts the gate used to compare
    // cannot see either move.
    const degradedFindings = Object.fromEntries(
      seededLabels(labels).map((label) => [
        label.fixture,
        [findingFor(label, { startLine: label.line + 3, endLine: label.line + 3, severity: "info" })],
      ]),
    );
    const degraded = scoreCorpus(labels, degradedFindings);
    expect(degraded.counts.truePositives).toBe(recorded.counts.truePositives);
    expect(degraded.counts.falsePositives).toBe(recorded.counts.falsePositives);
    expect(degraded.counts.falseNegatives).toBe(recorded.counts.falseNegatives);
    expect(degraded.anchorAccuracy.meanAbsoluteLineOffset).toBe(3);
    expect(degraded.severityCalibration.exactSeverityMatchRate).toBe(0);

    const disagreements = drift(baseline, baselineFrom(labels, runs, degraded));
    expect(disagreements.length).toBeGreaterThan(0);
    expect(disagreements.some((line) => line.includes("anchored"))).toBe(true);
    expect(disagreements.some((line) => line.includes("severity"))).toBe(true);
  });

  test("passes when the run reproduces the recorded anchors and severities", () => {
    const labels = loadCorpus();
    const runs = successfulRuns(labels);
    const score = scoreCorpus(labels, perfectFindings(labels));
    expect(drift(baselineFrom(labels, runs, score), baselineFrom(labels, runs, score))).toEqual([]);
  });

  test("fails when a false positive moves, regrades, recategorizes, appears or goes", () => {
    const labels = loadCorpus();
    const spurious: ReviewFinding = { path: "src/invoice.ts", startLine: 1, severity: "info", category: "style" };
    const baselineWith = (...findings: ReviewFinding[]) =>
      baselineFrom(labels, successfulRuns(labels), scoreCorpus(labels, { ...perfectFindings(labels), "clean-rename": findings }));
    const recorded = baselineWith(spurious);

    expect(drift(recorded, baselineWith(spurious))).toEqual([]);
    for (const change of [{ path: "src/other.ts" }, { startLine: 99 }, { severity: "critical" }, { category: "security" }] as const) {
      expect(drift(recorded, baselineWith({ ...spurious, ...change }))).toEqual([
        "clean-rename: false positive gone: src/invoice.ts:1 info style",
        expect.stringMatching(/^clean-rename: new false positive: /),
      ]);
    }
    expect(drift(recorded, baselineWith(spurious, spurious))).toEqual([
      "clean-rename: new false positive: src/invoice.ts:1 info style",
    ]);
    expect(drift(recorded, baselineWith())).toEqual([
      "clean-rename: false positive gone: src/invoice.ts:1 info style",
    ]);
  });

  test("round-trips a baseline and refuses anything else", () => {
    const labels = loadCorpus();
    const baseline = baselineFrom(labels, successfulRuns(labels), scoreCorpus(labels, perfectFindings(labels)));
    expect(decodeBaseline(JSON.stringify(baseline))).toEqual(baseline);
    expect(() => decodeBaseline(JSON.stringify({ ...baseline, version: 2 }))).toThrow(/version 2, expected 3/);
    for (const bad of ["", "null", "[]", "{}", '{"version":3}', JSON.stringify({ ...baseline, reviewer: "live" })]) {
      expect(() => decodeBaseline(bad)).toThrow();
    }
  });

  test("records an anchor and a severity for every planted bug", () => {
    const labels = loadCorpus();
    const baseline = committedBaseline();

    for (const label of seededLabels(labels)) {
      const record = baseline.records.find((candidate) => candidate.fixture === label.fixture);
      expect(record).toBeDefined();
      const anchor = record!.anchors.find(
        (candidate) => candidate.path === label.file && candidate.line === label.line,
      );
      expect(anchor).toBeDefined();
      expect(anchor!.expectedSeverity).toBe(label.severity);
      expect(record!.anchors.filter((candidate) => candidate.anchoredLine !== null).length).toBe(record!.matches);
    }
  });
});

describe("review seeded-bug scorecard", () => {
  test("names every fixture the committed baseline misses", () => {
    const missed = committedBaseline()
      .records.filter((record) => record.falseNegatives > 0)
      .map((record) => record.fixture)
      .sort((left, right) => left.localeCompare(right));
    expect(missed.length).toBeGreaterThan(0);

    const scorecard = readFileSync(join(import.meta.dirname, "SCORECARD.md"), "utf8");
    const section = scorecard.split("### Missed fixtures")[1];
    expect(section).toBeDefined();
    const listed = [...section!.split(/\n#{2,3} /)[0].matchAll(/^- `([^`]+)`$/gm)].map((match) => match[1]);
    expect(listed).toEqual(missed);
  });
});
