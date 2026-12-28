import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as BaselineFile from "./baseline.ts";
import { answerReview } from "./deterministicReviewer.ts";
import { layerMemory } from "./host.ts";
import { loadCorpus } from "./labels.ts";
import * as Run from "./run.ts";
import { scriptedSeats } from "./scriptedSeats.ts";

const scratch: string[] = [];

function scratchDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "review-seeded-run-test-"));
  scratch.push(directory);
  return directory;
}

/** Runs `script` with no Git on `PATH`, so the first fixture fails at once. */
function runWithoutGit(runtime: string, script: string) {
  return spawnSync(runtime, [script], {
    cwd: import.meta.dirname,
    env: { ...process.env, PATH: scratchDir() },
    encoding: "utf8",
    timeout: 60_000,
  });
}

afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the suite's exit code", () => {
  test("is 2 when a fixture cannot be materialized", () => {
    const result = runWithoutGit(process.execPath, join(import.meta.dirname, "run.ts"));
    expect(result.error).toBeUndefined();
    expect(result.stderr).toContain("review-seeded-bugs: ");
    expect(result.status).toBe(2);
  }, 90_000);

  test("comes from a real run when launched through a symlinked checkout", () => {
    const checkout = join(scratchDir(), "checkout");
    symlinkSync(resolve(import.meta.dirname, "../../../.."), checkout);
    const result = runWithoutGit(process.execPath, join(checkout, ".smithers/flows/review/seeded-bugs/run.ts"));
    expect(result.error).toBeUndefined();
    expect(result.stderr).toContain("review-seeded-bugs: ");
    expect(result.status).toBe(2);
  }, 90_000);

  test("a baseline with no records is refused rather than compared", () => {
    expect(() => BaselineFile.parseBaseline('{"version":2}')).toThrow(/records/);
  });
});

describe("the live report", () => {
  const labels = loadCorpus().filter((label) => label.fixture === "clean-refactor");

  test.each([
    ["names a failed review and exits 2", () => undefined, 2],
    ["exits 0 when every fixture was reviewed", answerReview, 0],
  ] as const)("%s", async (_name, answer, expected) => {
    const reportRoot = scratchDir();
    const code = await Run.runLive(labels, layerMemory(scriptedSeats(answer), {}), reportRoot);
    const [stamp] = readdirSync(reportRoot);
    const scorecard = readFileSync(join(reportRoot, stamp, "SCORECARD.md"), "utf8");
    expect(scorecard.includes("- clean-refactor: failed")).toBe(expected === 2);
    expect(scorecard).toContain(
      expected === 2 ? "- Verdicts: 0 fail, 0 pass, 1 incomplete" : "- Verdicts: 0 fail, 1 pass, 0 incomplete",
    );
    expect(code).toBe(expected);
  }, 120_000);
});
