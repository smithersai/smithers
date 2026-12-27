/** Identify measurements before the first fixture runs. */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { availableParallelism, cpus, hostname } from "node:os"

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

function identity(env: NodeJS.ProcessEnv) {
  if (env.GITHUB_ACTIONS === "true") {
    const { GITHUB_SHA: revision, GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt, GITHUB_JOB: job } = env
    assert(revision && id && attempt && job, "Missing Actions run identity")
    return { revision, run: [id, attempt, job].join("/") }
  }
  const { SMITHERS_BENCH_REVISION: revision, SMITHERS_BENCH_RUN: run } = env
  if (!revision && !run) return undefined
  assert(revision && run, "Missing local benchmark identity")
  return { revision, run }
}

export function receipt(env: NodeJS.ProcessEnv) {
  const source = identity(env)
  // Standalone bench/gate measurements still work, but cannot be reused by Uphill.
  if (!source) return undefined
  const hardware = digest([cpus()[0]?.model, availableParallelism(), process.platform, process.arch])
  const definition = digest(
    ["gate.mjs", "corpus.mjs", "baseline.json"].map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
  )
  return {
    ...source,
    hardware,
    definition,
    // Verify same-job use without recording a host name or persistent machine ID.
    origin: digest([source.run, hostname(), hardware])
  }
}

export type Receipt = NonNullable<ReturnType<typeof receipt>>
