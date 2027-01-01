/**
 * A test that times out stops awaiting its child process, so the `finally`
 * that would kill the child never runs, and the worker exits without killing
 * it. On the test farm such children outlived their runs by days. Each case
 * here starts a fixture child through the helper its own test uses, abandons
 * it the way a timed-out test does, runs the teardown those files register
 * (`ChildProcesses.reap`), and then asks the process table whether the child
 * is still alive.
 */
import { afterEach, describe, expect, it } from "@effect/vitest"
import { spawn as nodeSpawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { fileURLToPath } from "node:url"
import * as ChildProcesses from "./ChildProcesses.ts"
import * as LeaseReclaimProcess from "./LeaseReclaimProcess.ts"
import * as ReclaimedAttemptProcess from "./ReclaimedAttemptProcess.ts"

const windows = process.platform === "win32"

/**
 * Windows has no `ps`, and the one Git for Windows puts on PATH rejects `-o`. This prints Win32_Process in the shape
 * `ps` prints below, with the parent pid as the group: Windows has no groups, and `taskkill /T` follows parents. It
 * writes UTF-8 bytes itself, because the console code page would mangle a path outside ASCII.
 */
const windowsProcessTable = [
  "$ErrorActionPreference = 'Stop'",
  "$found = ([wmisearcher]'SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process').Get()",
  "$lines = foreach ($one in $found) { '{0} {1} R {2}' -f $one.ProcessId, $one.ParentProcessId, $one.CommandLine }",
  "$bytes = [Text.Encoding]::UTF8.GetBytes($lines -join [char]10)",
  "[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)"
].join("; ")

const listProcesses = () => {
  const output = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 } as const
  if (!windows) {
    return spawnSync("ps", ["-A", "-ww", "-o", "pid=,pgid=,stat=,args="], {
      ...output,
      env: { LC_ALL: "C", PATH: "/usr/bin:/bin" }
    })
  }
  const root = process.env.SystemRoot ?? "C:\\Windows"
  return spawnSync(
    win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", windowsProcessTable],
    { ...output, env: { SystemRoot: root }, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }
  )
}

interface Running {
  readonly pid: number
  /** The process group; on Windows, the parent pid. */
  readonly group: number
  readonly args: string
}

/** Live processes whose command line names `fixture` and this case's own `filename`. */
const alive = (fixture: string, filename: string): Array<Running> => {
  const ps = listProcesses()
  if (ps.status !== 0) {
    throw new Error(`process listing failed (${ps.status}): ${ps.stderr}`, { cause: ps.error })
  }
  return ps.stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (match === null || match[3]!.startsWith("Z")) return []
    const args = match[4]!
    return args.includes(fixture) && args.includes(filename)
      ? [{ pid: Number(match[1]), group: Number(match[2]), args }]
      : []
  })
}

let directory: string | undefined
const leaked: Array<number> = []

afterEach(async () => {
  // A red run must not leave its own evidence behind, including a child whose case failed before reaping it.
  await ChildProcesses.reap()
  for (const pid of leaked.splice(0)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // already gone
    }
  }
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

const scratch = async (prefix: string, name: string): Promise<string> => {
  directory = await mkdtemp(join(tmpdir(), prefix))
  return join(directory, name)
}

const reapHost = fileURLToPath(new URL("./fixtures/reap-host.ts", import.meta.url))

/** Prints the pid of a sleeper detached from this leader's libuv job object, so only a tree kill reaches it. */
const windowsLeader = [
  "const { spawn } = require('node:child_process')",
  "const args = ['-e', 'setTimeout(() => {}, 600000)', process.argv[1]]",
  "console.log(spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).pid)",
  "setInterval(() => {}, 1000)"
].join("; ")

describe("test children do not outlive their teardown", () => {
  it.each(["exit", "SIGTERM"] as const)("a worker ended by %s kills its child's process group", async (ending) => {
    const host = nodeSpawn(process.execPath, [reapHost, ending], { stdio: ["ignore", "pipe", "inherit"] })
    let output = ""
    host.stdout.setEncoding("utf8")
    host.stdout.on("data", (chunk: string) => {
      output += chunk
    })
    const ended = once(host, "exit")
    await new Promise<void>((resolve) => host.stdout.once("data", () => resolve()))
    const child = Number(output.trim())
    leaked.push(child)
    if (ending === "SIGTERM") host.kill("SIGTERM")
    const [code, signal] = await ended
    expect(ending === "SIGTERM" ? signal : code).toBe(ending === "SIGTERM" ? "SIGTERM" : 0)
    expect(alive("", "").filter((found) => found.pid === child)).toEqual([])
  })

  it("reaps a reclaimed-attempt child whose test stopped awaiting it", async () => {
    const filename = await scratch("reap-reclaimed-attempt-", "engine.db")
    // Abandoned, as a timed-out test abandons it: nothing awaits the marker.
    const abandoned = ReclaimedAttemptProcess.killDuringTest(filename).catch(() => undefined)
    expect(alive(ReclaimedAttemptProcess.fixture, filename)).toHaveLength(1)
    await ChildProcesses.reap()
    const left = alive(ReclaimedAttemptProcess.fixture, filename)
    leaked.push(...left.map((child) => child.pid))
    expect(left).toEqual([])
    await abandoned
  })

  it("reaps a lease-reclaim child whose test never killed it", async () => {
    const filename = await scratch("reap-lease-reclaim-", "runs.db")
    const child = LeaseReclaimProcess.launch(filename, "reap-after-abandon")
    expect(alive(LeaseReclaimProcess.fixture, filename).map((found) => found.pid)).toEqual([child.pid])
    await ChildProcesses.reap()
    const left = alive(LeaseReclaimProcess.fixture, filename)
    leaked.push(...left.map((found) => found.pid))
    expect(left).toEqual([])
  })

  it("kills the whole process group of a child it kills on purpose", async () => {
    const filename = await scratch("reap-group-", "marker")
    // The shell can print $! before its grandchild has exec'd sleep. Verify the
    // actual sleeper and its group before testing that a single kill reaches both.
    // Windows has neither sh nor sleep, so Node plays both, and its command line names `filename` instead.
    const [command, flag, script, sleeper] = windows
      ? [process.execPath, "-e", windowsLeader, filename] as const
      : ["/bin/sh", "-c", "sleep 600 & echo \"$!\"; wait", "sleep 600"] as const
    const child = ChildProcesses.spawn(command, [flag, script, filename])
    let pid: number
    try {
      pid = Number(
        await ChildProcesses.waitForLine(child, (line) => /^[1-9]\d*$/.test(line), {
          timeoutMs: 2000,
          description: "grandchild pid"
        })
      )
      const sleepers = () =>
        alive(sleeper, "")
          .filter((found) => (windows || found.args === sleeper) && found.group === child.pid)
          .map((found) => found.pid)
      await expect.poll(sleepers, { interval: 20, timeout: 2000 }).toEqual([pid])
    } finally {
      await ChildProcesses.kill(child)
    }
    const left = alive(sleeper, "").filter((found) => found.pid === pid)
    leaked.push(...left.map((found) => found.pid))
    expect(left).toEqual([])
    expect(ChildProcesses.pids()).toEqual([])
  })
})
