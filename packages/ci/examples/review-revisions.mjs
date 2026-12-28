#!/usr/bin/env node
// Source-only review experiment. Read two committed trees, never the checkout or the code they contain.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

const usage = "node review-revisions.mjs --approved REV --head REV [--evidence FILE] [--json]"
const notice = "Review aid only. Run all required checks on the new head. No result or approval transfers."
const git = (...args) => {
  const bytes = execFileSync("git", ["--no-replace-objects", "--literal-pathspecs", ...args], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024
  })
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
}
const commit = (ref) => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim()
const fields = (text) => text.split("\0").slice(0, -1)
const contains = (input, path) => path === input || path.startsWith(input + "/")
const validPath = (path) =>
  typeof path === "string" && !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..")

function review(approved, head, evidence) {
  // Direct tree comparison also sees changes on a rebased branch. Never hide the old side of a move.
  const diff = fields(git("diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none",
    "--no-relative", "--no-renames", "--name-status", "-z", approved, head, "--"))
  const changes = []
  for (let i = 0; i < diff.length; i += 2) changes.push({ status: diff[i], path: diff[i + 1] })
  const uncovered = new Set(changes.map(({ path }) => path))
  const shared = changes.filter(({ path }) =>
    /^(?:\.github\/(?:workflows|actions)\/|\.smithers\/|(?:package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|tsconfig\.json)$)/.test(path)
  )
  const names = new Set()
  if (!Array.isArray(evidence?.checks)) throw new Error("Expected a checks array in the evidence file.")
  const checks = evidence.checks.map((check) => {
    const { name, result, inputs } = check ?? {}
    if (typeof name !== "string" || !name.trim() || names.has(name)) {
      throw new Error("Each check needs a unique, nonempty name.")
    }
    names.add(name)
    const recheck = (reason, changed = []) => ({ name, status: "recheck", reason, changed })
    if (evidence.revision !== approved) return recheck("Evidence does not match the full approved commit ID.")
    if (!Array.isArray(inputs) || !inputs.length || !inputs.every(validPath)) {
      return recheck("Missing or invalid input paths. Supply exact repository-relative paths.")
    }
    const tracked = fields(git("ls-tree", "--full-tree", "-z", approved, "--", ...inputs))
    const known = new Set(tracked.filter((entry) => /^(100644|100755|040000) /.test(entry))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1)))
    if (inputs.some((input) => !known.has(input))) {
      return recheck("An input was absent or was a link at the approved revision.")
    }
    const changed = changes.filter(({ path }) => inputs.some((input) => contains(input, path))).map(({ path }) => path)
    for (const path of changed) uncovered.delete(path)
    if (result !== "passed") return recheck("No previous pass recorded.", changed)
    if (changed.length) return recheck("Declared inputs changed.", changed)
    if (shared.length) return recheck("Shared CI or project configuration changed.", shared.map(({ path }) => path))
    return { name, status: "unchanged", reason: "Previously passed. Declared inputs are unchanged.", changed }
  })
  return { approved, head, changes, checks, uncovered: [...uncovered], notice }
}

const quote = (text) => JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "�")
function print(report) {
  console.log("Since approval  " + report.approved.slice(0, 12) + " → " + report.head.slice(0, 12))
  if (!report.changes.length) console.log("No tracked files changed.")
  for (const { status, path } of report.changes) console.log("  " + status + "  " + quote(path))
  if (!report.checks.length) console.log("No prior check evidence supplied.")
  for (const { name, status, reason, changed } of report.checks) {
    console.log("\n" + (status === "unchanged" ? "Unchanged inputs" : "Recheck") + "  " + quote(name))
    console.log("  " + reason)
    for (const path of changed) console.log("  " + quote(path))
  }
  if (report.checks.length && report.uncovered.length) {
    console.log("\nOutside declared check inputs")
    for (const path of report.uncovered) console.log("  " + quote(path))
  }
  console.log("\n" + report.notice)
  console.log("Inspect the patch with git diff " + report.approved + " " + report.head + " --")
}

try {
  const { values } = parseArgs({
    options: {
      approved: { type: "string" }, head: { type: "string" }, evidence: { type: "string" },
      json: { type: "boolean" }, help: { type: "boolean" }
    }
  })
  if (values.help) console.log(usage)
  else {
    if (!values.approved || !values.head) throw new Error(usage)
    const evidence = values.evidence === undefined ? { checks: [] } : JSON.parse(readFileSync(values.evidence, "utf8"))
    const report = review(commit(values.approved), commit(values.head), evidence)
    if (values.json) console.log(JSON.stringify(report))
    else print(report)
  }
} catch (error) {
  const message = error instanceof SyntaxError ? "Expected valid evidence JSON."
    : error.status !== undefined ? "Could not read both Git trees. Check the revisions and local history."
    : error.message
  console.error("review-revisions: " + quote(message))
  process.exitCode = 2
}
