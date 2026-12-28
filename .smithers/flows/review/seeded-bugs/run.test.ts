import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerReview } from "./deterministicReviewer.ts";
import { withoutGitVariables } from "./fixtureRepo.ts";
import { loadCorpus } from "./labels.ts";
import { main } from "./run.ts";
import { scriptedSeats } from "./scriptedSeats.ts";

const labels = loadCorpus();
const only = (...fixtures: string[]) => labels.filter((label) => fixtures.includes(label.fixture));
const refusing = scriptedSeats(() => undefined);

let scratch = "";
let out = "";
let err = "";
let restore: () => void = () => {};

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "review-seeded-run-test-"));
  out = err = "";
  const stdout = spyOn(process.stdout, "write").mockImplementation((text) => ((out += String(text)), true));
  const stderr = spyOn(process.stderr, "write").mockImplementation((text) => ((err += String(text)), true));
  restore = () => (stdout.mockRestore(), stderr.mockRestore());
});

afterEach(() => {
  restore();
  rmSync(scratch, { recursive: true, force: true });
});

/** The one report a live run wrote. */
function report(): { runs: { status: string; unreviewed: string[] }[]; score: Record<string, unknown>; scorecard: string } {
  const [stamp, ...others] = readdirSync(scratch);
  expect(others).toEqual([]);
  const read = (name: string) => readFileSync(join(scratch, stamp, name), "utf8");
  return { ...JSON.parse(read("report.json")), scorecard: read("SCORECARD.md") };
}

describe("the command line", () => {
  test.each([[["--udpate"]], [["--live", "--update"]], [["--update", "--update"]], [["corpus"]]])(
    "refuses %j before it reviews anything",
    async (argv) => {
      expect(await main(argv, { seats: refusing })).toBe(2);
      expect(err).toContain("usage: bun ");
      expect(out).toBe("");
    },
  );
});

describe("the gate", () => {
  test.each([
    ["missing", null],
    ["malformed", '{"version":3}'],
    ["not JSON", "{"],
    ["from an older version", '{"version":2,"reviewer":"deterministic","records":[]}'],
  ])("cannot decide against a baseline that is %s", async (_, text) => {
    const baselinePath = join(scratch, "baseline.json");
    if (text !== null) writeFileSync(baselinePath, text);
    expect(await main([], { baselinePath, labels: only("clean-rename") })).toBe(2);
    expect(err).toStartWith("review-seeded-bugs: ");
    expect(out).toBe("");
  });

  test("records a baseline, matches it, and reports a review that then fails", async () => {
    const options = { baselinePath: join(scratch, "baseline.json"), labels: only("missing-await") };
    expect(await main(["--update"], options)).toBe(0);
    expect(await main([], options)).toBe(0);
    out = "";
    expect(await main([], { ...options, seats: refusing })).toBe(1);
    expect(out).toContain("missing-await: status success -> failed");
    expect(out).toContain("missing-await: matched bugs 1 -> 0");
  }, 120_000);

  test("does not record a review that failed", async () => {
    const baselinePath = join(scratch, "baseline.json");
    expect(await main(["--update"], { baselinePath, labels: only("clean-rename"), seats: refusing })).toBe(2);
    expect(err).toContain("baseline unchanged");
    expect(existsSync(baselinePath)).toBe(false);
  }, 120_000);
});

describe("a live run", () => {
  test("in which every review failed reports no score and exits 2", async () => {
    const options = { labels: only("clean-rename", "missing-await"), seats: refusing, reportRoot: scratch };
    expect(await main(["--live"], options)).toBe(2);
    expect(err).toContain("2 fixture(s) were not fully reviewed");
    const { runs, score, scorecard } = report();
    expect(runs.map((run) => run.status)).toEqual(["failed", "failed"]);
    for (const run of runs) expect(run.unreviewed.join()).toContain("file review");
    expect(score).toMatchObject({ recall: null, precision: null });
    expect(scorecard).toContain("- `missing-await` (failed): ");
    expect(scorecard).toContain("- Fixtures scored: 0/2");
    for (const metric of ["Recall", "Precision", "F1"]) expect(scorecard).toContain(`- ${metric}: n/a`);
  }, 120_000);

  test("leaves a partly reviewed fixture out of the score and says why", async () => {
    const seats = scriptedSeats((ask) =>
      ask.includes("Current file path: src/session.ts") ? undefined : answerReview(ask),
    );
    const options = { labels: only("cross-file-signature-mismatch", "missing-await"), seats, reportRoot: scratch };
    expect(await main(["--live"], options)).toBe(2);
    const { score, scorecard } = report();
    expect(score).toMatchObject({ recall: 1, precision: 1, counts: { plantedBugs: 1, falseNegatives: 0 } });
    expect(scorecard).toContain("- `cross-file-signature-mismatch` (completed_with_warnings): src/session.ts: ");
  }, 120_000);

  test("that reviewed everything exits 0", async () => {
    const options = { labels: only("missing-await"), seats: scriptedSeats(answerReview), reportRoot: scratch };
    expect(await main(["--live"], options)).toBe(0);
    expect(report().scorecard).not.toContain("Not fully reviewed");
    expect(err).toBe("");
  }, 120_000);
});

test("a run started from a git hook reviews the fixture, not the caller's change", async () => {
  const victim = join(scratch, "victim");
  mkdirSync(victim);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=v", "-c", "user.email=v@example.com", ...args], {
      cwd: victim,
      encoding: "utf8",
      env: withoutGitVariables(process.env),
    });
  git("init", "--quiet");
  writeFileSync(join(victim, "private.ts"), "export const secret = 1;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "original");
  writeFileSync(join(victim, "private.ts"), "export const secret = 2;\n");
  const before = [git("log", "--format=%H"), git("status", "--porcelain")];

  const asked: string[] = [];
  const seats = scriptedSeats((ask) => (asked.push(ask), answerReview(ask)));
  const inherited = { GIT_DIR: join(victim, ".git"), GIT_WORK_TREE: victim, GIT_INDEX_FILE: join(victim, ".git", "index") };
  Object.assign(process.env, inherited);
  try {
    const reportRoot = join(scratch, "report");
    expect(await main(["--live"], { labels: only("missing-await"), seats, reportRoot })).toBe(0);
  } finally {
    for (const name of Object.keys(inherited)) delete process.env[name];
  }
  expect(asked.join("\n")).toContain("Current file path: src/order.ts");
  expect(asked.join("\n")).not.toContain("private.ts");
  expect(out).toContain("- Recall: 100% (1/1)");
  expect([git("log", "--format=%H"), git("status", "--porcelain")]).toEqual(before);
}, 120_000);
