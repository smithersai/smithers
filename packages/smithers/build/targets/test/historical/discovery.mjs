import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import * as I from "../../src/Input.ts"
import { defaultIo } from "../../src/SafeFs.ts"

export async function workspace(body) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "targets-discovery-")))
  async function write(path, text = "") {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  try {
    return await body(root, write)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

// Enumerate every sequence of no decision, exclusion and negation across
// three scopes. An ignored ancestor shuts off traversal before the last two.
export async function precedence() {
  return workspace(async (root, write) => {
    const rules = ["*.tmp", "*.log", "!**/*.log"]
    const cases = []
    for (const closed of [false, true]) {
      for (let i = 0; i < 27; i++) {
        const decisions = [i % 3, Math.floor(i / 3) % 3, Math.floor(i / 9)]
        const base = "tree/g" + cases.length
        const leaf = base + "/middle/last"
        const file = leaf + "/keep.log"
        await write(base + "/.gitignore", rules[decisions[0]] + "\n" + (closed ? "middle/\n" : ""))
        await write(base + "/middle/.gitignore", rules[decisions[1]] + "\n")
        await write(leaf + "/.gitignore", rules[decisions[2]] + "\n")
        await write(file, "data")
        cases.push({ file, leaf, closed, decisions })
      }
    }
    // Use a new, isolated index. Inherited Git worktree and excludes settings
    // must not change the oracle or allow writes outside the fixture.
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: root,
          XDG_CONFIG_HOME: root,
          GIT_CONFIG_NOSYSTEM: "1",
          SystemRoot: process.env.SystemRoot
        }
      })
    git("init", "--quiet")
    const logs = (paths) => paths.filter((x) => x.endsWith(".log")).sort()
    const expected = logs(git("ls-files", "--others", "--exclude-standard", "-z").split("\0"))
    assert.equal(expected.length, 14)
    const discovered = logs(await I.discoverFiles(root))
    assert.deepEqual(discovered, expected)
    for (const glob of ["**/*.log", "tree/**/*.log", "tree/*/middle/last/*.log"]) {
      assert.deepEqual(await I.expandGlob(root, "", glob), expected, glob)
    }
    for (const row of cases) {
      const actual = await I.expandGlob(root, "", row.leaf + "/*.log")
      row.visible = discovered.includes(row.file)
      assert.deepEqual(actual, row.visible ? [row.file] : [], row.file)
    }
    return cases
  })
}

// Count live calls through the real filesystem seam. The gate stretches the
// first wave only. A timer releases it even when the walk has little parallelism.
export function listingTraces() {
  return workspace(async (root, write) => {
    const traces = []
    const expected = []
    for (let i = 0; i < 96; i++) {
      const file = "src/d" + Math.floor(i / 8) + "/child" + (i % 8) + "/entry.ts"
      await write(file)
      expected.push(file)
    }
    expected.sort()
    for (const method of ["discover", "glob"]) {
      const levels = [0]
      let active = 0, peak = 0, listings = 0, timer
      const gate = Promise.withResolvers()
      const io = {
        ...defaultIo,
        async readdir(path, limit) {
          listings++
          peak = Math.max(peak, ++active)
          levels.push(active)
          try {
            if (/[\\/]child\d+$/.test(path)) {
              timer ??= setTimeout(gate.resolve, 150)
              if (active > 32) gate.resolve()
              await gate.promise
            }
            return await defaultIo.readdir(path, limit)
          } finally {
            levels.push(--active)
          }
        }
      }
      const start = performance.now()
      try {
        const files = method === "discover"
          ? await I.discoverFiles(root, { io })
          : await I.expandGlob(root, "", "src/**/*.ts", { io })
        assert.deepEqual(files, expected)
        assert.equal(active, 0)
        assert.equal(listings, 2 + 12 + 96, "one listing per directory, including the root and src")
        assert.ok(peak <= 32, "concurrent listings: " + peak)
        assert.equal(levels.length, listings * 2 + 1)
        traces.push({ method, listings, peak, includingGateMs: performance.now() - start, levels })
      } finally {
        clearTimeout(timer)
        gate.resolve()
      }
    }
    return traces
  })
}
