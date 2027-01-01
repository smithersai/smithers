// A standalone jj executable for hosts where a shell script cannot be spawned as jj.
import { writeFileSync } from "node:fs"

const mode = process.env.FLOWS_FAKE_JJ
const command = process.argv[2]
const errors = new Map([
  ["conflict", "Error: would leave conflicts in note.txt"],
  ["revision-not-found", "Error: Revision not found"],
  ["path-doesnt-exist", "Error: Path doesn't exist"],
  ["revision-doesnt-exist", "Error: Revision \"conflict-fix\" doesn't exist"],
  ["conflict-named-path", "Error: Path doesn't exist: docs/conflict-resolution.md"],
  ["chained-conflict", "Error: Failed to update the working copy\nCaused by: The merge would leave conflicts"],
  ["revset-parse", "Error: Failed to parse revset: Syntax error"],
  ["revset-fewer", "Error: The revset has fewer than the expected 1 revisions (got 0)"],
  ["revset-more", "Error: The revset has more than the expected 1 revisions"]
])

if (command === "--version") {
  process.stdout.write("jj 0.39.0\n")
} else if (mode === "refused") {
  process.stderr.write(
    "Warning: Refused to snapshot some files:\n" +
      "  artifact.bin: 2.0MiB (2097152 bytes); the maximum size allowed is 1.0MiB (1048576 bytes)\n"
  )
} else if (mode === "stdout-only") {
  process.stdout.write("Error: reported on stdout\n")
  process.exitCode = 1
} else if (mode === "long-stderr") {
  const warnings = Array.from({ length: 4000 }, (_, i) => `Warning: line ${i} of a long warning\n`)
  process.stderr.write(warnings.join("") + "Error: Revision not found\n")
  process.exitCode = 1
} else if (mode === "silent-exit") {
  process.exitCode = 3
} else if (mode === "op-alias") {
  if (command === "op") process.stdout.write("@\n")
  if (command === "log" || command === "diff") writeFileSync(process.env.FLOWS_FAKE_JJ_MARKER!, "")
} else if (mode === "revert-not-json" || mode === "revert-not-string") {
  if (command === "revert") writeFileSync(process.env.FLOWS_FAKE_JJ_MARKER!, "")
  else process.stdout.write(mode === "revert-not-json" ? "docs/a.md\n" : "42\n")
} else if (mode !== "ok") {
  const error = errors.get(mode ?? "")
  if (error === undefined) throw new Error(`unknown jj fixture mode: ${mode}`)
  process.stderr.write(error + "\n")
  process.exitCode = 1
}
