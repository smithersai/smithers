/**
 * An interrupted backfill stops, and starts nothing else.
 *
 *   node fixtures/check-backfill-signals.mjs
 *
 * Runs the real codex-backfill.sh with a stub agent and a stub docker. Spends nothing.
 */
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const rig = join(import.meta.dirname, "..")
const ids = ["stubsignal__one", "stubsignal__two"]
const read = (path) => existsSync(path) ? readFileSync(path, "utf8") : ""
const script = (path, body) => writeFileSync(path, `#!/bin/bash\n${body}\n`, { mode: 0o755 })

const interrupt = async ({ code, signal, waiting }) => {
  const root = mkdtempSync(join(tmpdir(), "swb-backfill-signal-"))
  const bench = join(root, "fullbench")
  const starts = join(root, "starts")
  const slots = join(bench, ".codex-slots")
  mkdirSync(slots, { recursive: true })
  mkdirSync(join(root, "bin"))
  script(join(root, "bin", "docker"), "exit 0")
  script(join(root, "auth.sh"), "exit 0")
  script(join(root, "run.sh"), `printf '%s\\n' "$1" >> "${starts}"\nsleep 60`)
  const rows = ids.map((id) => ({ kind: "instance", id, state: "cleaned", at: 1, verdict: "resolved" }))
  writeFileSync(join(bench, "manifest.jsonl"), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`)
  if (waiting) {
    const held = spawnSync(
      join(rig, "lib", "lock.sh"),
      ["acquire", join(slots, "0"), "--owner", String(process.pid), "--timeout", "0", "--quiet", "--label", "check"]
    )
    assert.equal(held.status, 0, "the check could not hold the only slot")
  }

  const child = spawn(join(rig, "codex-backfill.sh"), [], {
    detached: true,
    env: {
      ...process.env,
      FB_DIR: bench,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      SWB_CODEX_AUTH_CMD: join(root, "auth.sh"),
      SWB_CODEX_BACKFILL_JOBS: "1",
      SWB_CODEX_BACKFILL_SLOTS: "1",
      SWB_CODEX_BACKFILL_SLOT_POLL: "1",
      SWB_CODEX_LANE: "net",
      SWB_CODEX_RUN_CMD: join(root, "run.sh"),
      SWB_DISK_FREE_MIB: "100000",
      SWB_EVAL_LOG_ROOT: join(root, "eval-logs"),
      SWB_FULLBENCH_PINNED: "none"
    },
    stdio: ["ignore", "pipe", "inherit"]
  })
  let output = ""
  child.stdout.on("data", (chunk) => {
    output += chunk
  })
  const exited = once(child, "exit")
  try {
    const ready = () => waiting ? output.includes("waiting for one of") : read(starts) !== ""
    const deadline = Date.now() + 30_000
    while (!ready()) {
      assert.ok(child.exitCode === null && Date.now() < deadline, `the backfill never got going:\n${output}`)
      await sleep(50)
    }
    process.kill(-child.pid, signal)
    const result = await Promise.race([exited, sleep(15_000, undefined, { ref: false })])
    assert.deepEqual(result, [code, null], `${signal} did not stop the backfill:\n${output}`)
    assert.equal(read(starts).split("\n").filter(Boolean).length, waiting ? 0 : 1)
    const states = read(join(bench, "codex-manifest.jsonl")).split("\n").filter(Boolean)
      .map((line) => JSON.parse(line).state)
    assert.deepEqual(states, waiting ? [] : ["started"])
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch { /* the group is already gone */ }
    rmSync(root, { force: true, recursive: true })
  }
}

await interrupt({ code: 130, signal: "SIGINT", waiting: false })
await interrupt({ code: 143, signal: "SIGTERM", waiting: true })
console.log("check-backfill-signals: ok")
