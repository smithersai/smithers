// A standalone jj executable for hosts where a shell script cannot be spawned as jj.
import { spawn } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"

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
  ["revset-more", "Error: The revset has more than the expected 1 revisions"],
  ["stale", "Error: The working copy is stale (not updated since operation original)"]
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
} else if (mode === "hold-pipes") {
  const marker = process.env.FLOWS_FAKE_JJ_MARKER!
  if (command === "holder") {
    // Keep both inherited pipes open until the test releases us, even if jj exits first.
    writeFileSync(`${marker}.pid`, String(process.pid))
    const check = setInterval(() => {
      if (!existsSync(marker)) clearInterval(check)
    }, 10)
  } else {
    const holder = spawn(process.execPath, ["holder"], { detached: true, stdio: ["ignore", "inherit", "inherit"] })
    holder.unref()
  }
} else if (mode === "hold") {
  // Says nothing and never exits on its own: only a kill ends this invocation.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
} else if (mode === "flood") {
  // Never exits on its own while its output is read: the ceiling ends it.
  writeFileSync(`${process.env.FLOWS_FAKE_JJ_MARKER!}.pid`, String(process.pid))
  const chunk = "x".repeat(1024 * 1024)
  const flood = (): void => {
    process.stdout.write(chunk, (error) => {
      if (error) process.exit(1)
      setImmediate(flood)
    })
  }
  flood()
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
