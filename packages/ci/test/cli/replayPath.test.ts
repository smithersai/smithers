import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { expect, it } from "vitest"
import { replayPath } from "./replayPath.ts"

it("keeps replay tools and refusals independent of the outer build's temporary directory", () => {
  const root = mkdtempSync(join(tmpdir(), "replay-path-"))
  try {
    const shared = join(root, ".flows", "tmp")
    const tools = join(shared, "path-0123456789abcdef")
    const refusals = join(shared, "undeclared-fedcba9876543210")
    const ordinary = join(shared, "path-local")
    mkdirSync(tools, { recursive: true })
    mkdirSync(refusals)
    symlinkSync(process.execPath, join(tools, "node"))
    writeFileSync(join(refusals, "undeclared-tool"), "#!/bin/sh\nexit 127\n", { mode: 0o755 })
    const source = [tools, ordinary, "", refusals].join(delimiter)
    const path = replayPath(source, join(root, "own"))
    const entries = path.split(delimiter)
    expect(entries.slice(1, -1)).toEqual([ordinary, ""])

    // Merely retaining the original symlinks' parent would make a later
    // npm launch observe the shared directory again during path resolution.
    mkdirSync(join(shared, "path-aaaabbbbccccdddd"))
    renameSync(shared, join(root, "moved"))
    expect(readlinkSync(join(entries[0]!, "node"))).toBe(process.execPath)
    expect(spawnSync("undeclared-tool", [], { cwd: root, env: { PATH: path } }).status).toBe(127)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
