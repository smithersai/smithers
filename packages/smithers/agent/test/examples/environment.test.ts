/**
 * Pins deterministic test selection independently of provider credentials.
 *
 * @since 0.1.0
 */
import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { expect, it } from "vitest"

it.skipIf(process.env.SMITHERS_LIVE_EXAMPLES === "1")(
  "isolates the deterministic suite from every ambient provider key",
  () => {
    for (
      const key of [
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "SMITHERS_EXAMPLE_API_KEY",
        "KIMI_API_KEY",
        "X_API_KEY",
        "X_API_SECRET",
        "X_ACCESS_TOKEN",
        "X_ACCESS_SECRET"
      ]
    ) {
      expect(process.env[key] ?? "", key).toBe("")
    }
  }
)

it.each([
  { optIn: undefined, key: "selection-only" },
  { optIn: "0", key: "selection-only" },
  { optIn: "1", key: "selection-only" },
  { optIn: "1", key: "" },
  { optIn: "1", key: "selection-only", geminiKey: "" },
  { optIn: "1", key: "", geminiKey: "selection-only" }
])(
  "selects live tests only with opt-in and their prerequisites ($optIn, $key)",
  async ({ key, optIn, geminiKey = key }) => {
    const env: NodeJS.ProcessEnv = { ...process.env, OPENAI_API_KEY: key, GEMINI_API_KEY: geminiKey }
    delete env.SMITHERS_LIVE_EXAMPLES
    if (optIn !== undefined) env.SMITHERS_LIVE_EXAMPLES = optIn
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL("./fixtures/live-test-selection.ts", import.meta.url))
    ], { cwd: fileURLToPath(new URL("../..", import.meta.url)), env, timeout: 60_000 })
    const tests = JSON.parse(stdout) as ReadonlyArray<{ file: string; name: string; mode: string; timeout: number }>
    expect(tests).toHaveLength(3)
    for (const test of tests) {
      const available = test.file === "test/examples/12-agent-live-smoke.test.ts"
        ? key !== ""
        : test.file === "test/examples/14-agent-live-smoke-gemini.test.ts"
        ? geminiKey !== ""
        : true
      expect(test.mode).toBe(optIn === "1" && available ? "run" : "skip")
      expect(test.name).toContain("SMITHERS_LIVE_EXAMPLES=1")
      expect(test.timeout).toBe(300_000)
    }
  },
  90_000
)
