import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Host from "../src/host.ts"

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A recorded model whose every frame reads `check-status.txt` and answers with its text. */
const readReplay = (directory: string, name = "check-status.txt"): string => {
  const path = JSON.stringify(join(directory, name))
  const file = join(directory, "read.jsonl")
  const delta = (value: object) => JSON.stringify({ at: 0, event: { _tag: "model-delta", delta: value } })
  const cell = `const r = await ctx.call("read", { path: ${path} }); ctx.done(JSON.stringify(r))`
  writeFileSync(
    file,
    [
      JSON.stringify({ at: 0, event: { _tag: "model-requested" } }),
      delta({ type: "text-start", id: "cell" }),
      delta({ type: "text-delta", id: "cell", text: `\`\`\`cell\n${cell}\n\`\`\`` }),
      delta({ type: "text-end", id: "cell" }),
      JSON.stringify({ at: 0, event: { _tag: "model-settled", message: { stopReason: "stop" } } })
    ].join("\n")
  )
  return file
}

describe("Host.run between-turn reads (#1948)", () => {
  const session = (role?: "worker") => {
    const cwd = mkdtempSync(join(tmpdir(), "smithers-tui-read-cache-"))
    roots.push(cwd)
    writeFileSync(join(cwd, "check-status.txt"), "2 checks passed")
    const host = Host.make({ plugin: "supervised", cwd, environment: {}, judge: ScriptedJudge.layer, approvals: "all" })
    const seat = `replay:${readReplay(cwd)}`
    const answer = async () => {
      const trees: Array<string | undefined> = []
      const outcome = await host.run({
        prompt: "read",
        seat,
        history: [],
        onEvent: (event) => {
          if (event._tag !== "cell-call-started" || event.call.flowName !== "read") return
          expect(event.call.effects.tier).toBe("sealed")
          trees.push(event.call.epoch?.tree)
        },
        ...(role === undefined ? {} : { role })
      }).done
      if (outcome._tag !== "done") throw new Error(JSON.stringify(outcome))
      expect(trees.length).toBeGreaterThan(0)
      expect(trees[0]).toBeTruthy()
      expect(new Set(trees).size).toBe(1)
      return { text: outcome.answer, tree: trees[0] }
    }
    return { cwd, host, answer }
  }

  test("a chat turn reads what an interactive shell wrote after the previous turn", async () => {
    const { cwd, host, answer } = session()
    try {
      const first = await answer()
      expect(first.text).toContain("2 checks passed")
      // The `!printf stop-monitor > check-status.txt` the issue ran between turns.
      execFileSync("sh", ["-c", "printf stop-monitor > check-status.txt"], { cwd })
      const changed = await answer()
      expect(changed.text).toContain("stop-monitor")
      expect(changed.tree).not.toBe(first.tree)
    } finally {
      await host.dispose()
    }
  }, 25_000)

  test("a worker turn reads an edit made between turns, and an unchanged tree reads the same", async () => {
    const { cwd, host, answer } = session("worker")
    try {
      const first = await answer()
      expect(first.text).toContain("2 checks passed")
      const unchanged = await answer()
      expect(unchanged.text).toContain("2 checks passed")
      expect(unchanged.tree).toBe(first.tree)
      writeFileSync(join(cwd, "check-status.txt"), "stop-monitor")
      const changed = await answer()
      expect(changed.text).toContain("stop-monitor")
      expect(changed.tree).not.toBe(first.tree)
    } finally {
      await host.dispose()
    }
  }, 25_000)

  test.each(["check-status.txt", "target/status.txt"])(
    "a later frame sees another worker's edit to %s during the model wait without claiming that edit",
    async (name) => {
      const cwd = mkdtempSync(join(tmpdir(), "smithers-tui-midrun-read-"))
      roots.push(cwd)
      if (name === "target/status.txt") mkdirSync(join(cwd, "target"))
      writeFileSync(join(cwd, name), "original")
      const file = readReplay(cwd, name)
      const recorded = readFileSync(file, "utf8")
      // First frame observes; the next frame answers using the same read input.
      writeFileSync(
        file,
        recorded.replace("ctx.done(JSON.stringify(r))", "console.log(JSON.stringify(r))") + "\n" + recorded
      )
      const host = Host.make({
        plugin: "supervised",
        cwd,
        environment: {},
        judge: ScriptedJudge.layer,
        approvals: "all"
      })
      let requests = 0
      const mutations: boolean[] = []
      const trees = new Set<string | undefined>()
      try {
        const outcome = await host.run({
          prompt: "Read the current status",
          seat: `replay:${file}`,
          history: [],
          role: "worker",
          onEvent: (event) => {
            if (event._tag === "model-requested" && ++requests === 2) {
              writeFileSync(join(cwd, name), "changed by another worker")
            }
            if (event._tag === "mutation-observed") mutations.push(event.mutated)
            if (event._tag === "cell-call-started" && event.call.flowName === "read") trees.add(event.call.epoch?.tree)
          }
        }).done
        expect(outcome._tag).toBe("done")
        expect(outcome._tag === "done" && outcome.answer).toContain("changed by another worker")
        expect(requests).toBeGreaterThanOrEqual(2)
        expect(mutations.length).toBeGreaterThanOrEqual(2)
        expect(mutations).not.toContain(true)
        // The mutation observer deliberately excludes build output. Both frames
        // still need fresh reads even when they opened on the same digest.
        expect(trees.has(undefined)).toBe(false)
        expect(trees.size).toBe(name === "target/status.txt" ? 1 : 2)
      } finally {
        await host.dispose()
      }
    },
    25_000
  )
})
