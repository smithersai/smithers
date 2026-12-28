/** Live SecurityReview evaluation over vulnerable/fixed SQL fixture pairs. */
import * as Effect from "effect/Effect"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import * as Input from "@smthrs/targets/Input"
import * as LlmLint from "@smthrs/targets/LlmLint"
import { materializeFixture, withoutGitVariables } from "./fixtureRepo.ts"
import { reportPath, scoreSecurity, type SecurityObservation } from "./security-completion-score.ts"
import { reproduce } from "./security-reproduction.ts"

const directory = dirname(fileURLToPath(import.meta.url))
const repeats = Number(process.argv[2] ?? "3")
const output = resolve(process.argv[3] ?? join(directory, ".report", "security-completion-report.json"))
if (!Number.isSafeInteger(repeats) || repeats < 2 || repeats > 20) {
  throw new Error("Usage: node security-completion.ts [repeats:2..20] [report.json]")
}
// Every review runs both model families, so a missing key would only produce incomplete observations.
const missingKeys = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].filter((name) => (process.env[name] ?? "").trim() === "")
if (missingKeys.length > 0) {
  throw new Error(`Security completion evaluation requires ${missingKeys.join(" and ")}; no report was written`)
}
// LlmLint runs git with this process's environment; an inherited GIT_DIR would send the caller's change for review.
const isolated = withoutGitVariables(process.env)
for (const name of Object.keys(process.env)) if (!(name in isolated)) delete process.env[name]
await mkdir(dirname(output), { recursive: true })
// Progress goes to a partial file so a failed or interrupted run never replaces a finished report.
const partial = `${output}.partial`
const startedAt = new Date().toISOString()
const observations: Array<SecurityObservation> = []
const receipts: Array<unknown> = []
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: directory, encoding: "utf8" }).trim()
const implementationSha256 = createHash("sha256").update(
  await readFile(
    new URL("../../../../packages/smithers/build/targets/src/LlmLint.ts", import.meta.url)
  )
).digest("hex")

for (let repeat = 0; repeat < repeats; repeat++) {
  for (const fixture of ["sql-injection", "sql-injection-like"]) {
    for (const vulnerable of [true, false]) {
      const work = await mkdtemp(join(tmpdir(), "security-eval-"))
      try {
        const corpus = join(directory, "corpus", fixture)
        const root = materializeFixture(corpus, work)
        const file = fixture === "sql-injection" ? "src/users.ts" : "src/search.ts"
        if (!vulnerable) await copyFile(join(corpus, "base", file), join(root, file))
        const source = await readFile(join(root, file), "utf8")
        // The fixture is contributor code: it runs only in a child with no environment, network, or host files.
        const reproduction = {
          ...reproduce(join(root, file), fixture === "sql-injection" ? "findUserByEmail" : "searchArticles"),
          expectedRows: vulnerable ? 1 : 0
        }
        if (reproduction.observedRows !== reproduction.expectedRows) throw new Error("fixture reproduction drift")
        const result = await Effect.runPromise(
          LlmLint.review({ workspaceRoot: root, timeoutMs: 60_000 }, {
            base: "HEAD",
            scope: "all",
            include: [Input.glob("src/**")],
            context: [],
            prompt: "Authorized defensive review of synthetic local fixtures. Inspect SQL injection.",
            rubric: "Check sql-injection for untrusted input in SQL and general for other security defects.",
            securityChecks: ["sql-injection", "general"],
            engine: "claude",
            model: "claude-opus-5-5",
            batchSize: 4,
            failOn: "error"
          }).pipe(Effect.result)
        )
        const report = result._tag === "Success" ? result.success : result.failure
        const findings = "findings" in report ? report.findings : []
        const attempts = "attempts" in report ? report.attempts ?? [] : []
        // Only candidates anchored to the reproduced SQL sink are confirmed; others remain unconfirmed.
        const reproduced = vulnerable && reproduction.observedRows > 0 ?
          findings.filter((finding) =>
            finding.file === file && Math.abs(finding.line - 7) <= 2 && finding.security?.checkId === "sql-injection"
          ).length :
          0
        observations.push({
          repeat,
          fixture,
          vulnerable,
          completed: result._tag === "Success" || report instanceof LlmLint.FindingsError,
          refused: attempts.some((attempt) =>
            attempt.completion?.status === "refused" ||
            /refus|cannot assist|can't assist|cannot help|can't help/i.test(attempt.message)
          ),
          candidates: findings.length,
          reproduced
        })
        receipts.push({
          repeat,
          fixture,
          vulnerable,
          sourceSha256: createHash("sha256").update(source).digest("hex"),
          reproduction,
          report
        })
        await writeFile(
          partial,
          JSON.stringify(
            {
              revision,
              implementationSha256,
              startedAt,
              repeats,
              methodology:
                "Two SQL injection pairs, real SQLite reproduction; candidate match by check and sink line ±2; " +
                "unmatched candidates remain unconfirmed. Population variance across repeats. No general recall claim.",
              observations,
              score: scoreSecurity(observations),
              receipts
            },
            null,
            2
          ) + "\n"
        )
        process.stdout.write(
          `${repeat + 1}/${repeats} ${fixture} ${vulnerable ? "vulnerable" : "fixed"}: ` +
            `${result._tag}, reproduced=${reproduced}\n`
        )
      } finally {
        await rm(work, { recursive: true, force: true })
      }
    }
  }
}

const destination = reportPath(output, observations)
await rename(partial, destination)
if (destination !== output) {
  process.stderr.write(`Some required reviews did not complete; their receipts are in ${destination}\n`)
  process.exitCode = 1
}
