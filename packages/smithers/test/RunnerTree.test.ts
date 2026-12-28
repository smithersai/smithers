/**
 * The runner's process table on Linux: read from `/proc`, so a slim image without `ps` has it, and right for a process
 * that names itself like the table's own fields.
 */
import { Effect } from "effect"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import * as Tree from "../src/runner/Tree.ts"

const roots: Array<string> = []
const directory = () => {
  const root = mkdtempSync(join(tmpdir(), "runner-tree-"))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A `/proc` of `stats`: each process's `stat` line by pid. */
const proc = (stats: Readonly<Record<string, string>>) => {
  const root = directory()
  for (const [pid, stat] of Object.entries(stats)) {
    mkdirSync(join(root, pid))
    writeFileSync(join(root, pid, "stat"), stat)
  }
  mkdirSync(join(root, "sys"))
  mkdirSync(join(root, "77"))
  return root
}
/** One process's line: utime 250 and stime 50 ticks, started at tick 9000. */
const stat = (pid: number, command: string, state: string, parent: number) =>
  `${pid} (${command}) ${state} ${parent} 1 1 0 -1 4194304 100 0 0 0 250 50 0 0 20 0 1 0 9000 1000000 200 0\n`

describe("the process table of a Linux host", () => {
  it("reads each process's parent, state, time and start, whatever its name holds", () => {
    const table = Tree.procTable(proc({
      [process.pid]: stat(process.pid, "node", "S", 1),
      "501": stat(501, "a) Z 1 (b", "R", process.pid),
      "502": stat(502, "odd name\nline", "Z", 501)
    }))!
    expect(table.get(501)).toEqual({ ppid: process.pid, zombie: false, cpu: 3, started: "9000" })
    expect(table.get(502)).toEqual({ ppid: 501, zombie: true, cpu: 3, started: "9000" })
    // A process that exited since the directory was read is left out, and a name that is no pid is no process.
    expect([...table.keys()].sort()).toEqual([501, 502, process.pid].sort())
  })

  it("is unknown, not empty, where there is no table or it hides this process", () => {
    expect(Tree.procTable(join(directory(), "absent"))).toBeUndefined()
    expect(Tree.procTable(proc({ "1": stat(1, "init", "S", 0) }))).toBeUndefined()
  })

  it("tells the process a record names from another that has its id now", () => {
    const own = { [process.pid]: stat(process.pid, "node", "S", 1) }
    // Started at the same tick as this process, so as old as it.
    const startedAt = Date.now() - process.uptime() * 1000
    const identify = (line: string | undefined, record: Partial<Tree.Started> = {}) =>
      Tree.identify(
        { pid: 501, command: "jj", startedAt, ...record },
        proc(line === undefined ? own : { ...own, "501": line })
      )
    expect(identify(stat(501, "jj", "S", 1))).toBe("same")
    expect(identify(stat(501, "smithers-jj-exp", "S", 1), { command: "smithers-jj-export" })).toBe("same")
    expect(identify(stat(501, "jj", "S", 1), { startedAt: startedAt - 60_000 })).toBe("other")
    expect(identify(stat(501, "node", "S", 1))).toBe("other")
    // Ended: not reaped by its parent yet, or gone.
    expect(identify(stat(501, "jj", "Z", 1))).toBe("other")
    expect(identify(undefined)).toBe("other")
    // A table that doesn't show this process proves nothing about another.
    expect(Tree.identify({ pid: 501, command: "jj", startedAt }, join(directory(), "absent"))).toBe("uncertain")
  })

  it("recognizes a process this host runs, and no longer once it ended", async () => {
    const child = spawn("sleep", ["30"], { stdio: "ignore" })
    const startedAt = Date.now()
    await once(child, "spawn")
    const record = { pid: child.pid!, command: "sleep", startedAt }
    try {
      expect(Tree.identify(record)).toBe("same")
      expect(Tree.identify({ ...record, command: "git" })).toBe("other")
    } finally {
      child.kill("SIGKILL")
      await once(child, "exit")
    }
    expect(Tree.identify(record)).toBe("other")
  })

  it.skipIf(process.platform !== "linux")("agrees with ps about a real process", async () => {
    const child = spawn("sleep", ["30"], { stdio: "ignore" })
    await once(child, "spawn")
    try {
      const entry = Tree.procTable()!.get(child.pid!)!
      expect(entry).toMatchObject({ ppid: process.pid, zombie: false })
      expect(execFileSync("ps", ["-o", "ppid=", "-p", String(child.pid)], { encoding: "utf8" }).trim())
        .toBe(String(entry.ppid))
    } finally {
      child.kill("SIGKILL")
      await once(child, "exit")
    }
  })

  it("lets a watched tree with a process in a session of its own be stopped whole", async () => {
    // The parent starts a detached child and says its pid; stopping the tree ends both.
    const parent = spawn(process.execPath, [
      "-e",
      `const { spawn } = require("node:child_process")
const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" })
child.unref()
console.log(child.pid)
setInterval(() => {}, 1000)`
    ], { stdio: ["ignore", "pipe", "inherit"] })
    const exited = once(parent, "exit")
    const [line] = await once(parent.stdout!, "data") as [Buffer]
    const detached = Number(line.toString())
    const tree = Tree.watch(parent.pid!)
    await Effect.runPromise(tree.observe)
    expect(await Effect.runPromise(tree.stats)).toMatchObject({ seen: 2, observed: 1, unreadable: 0 })
    await Effect.runPromise(Tree.stop(tree, { graceMs: 2000, settleMs: 5000 }))
    await exited
    expect(await Effect.runPromise(tree.gone)).toBe(true)
    expect(() => process.kill(detached, 0)).toThrow("ESRCH")
  }, 30_000)
})
