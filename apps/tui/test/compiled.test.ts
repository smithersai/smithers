import { expect, it } from "bun:test"
import { chmodSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { privateDirectory } from "../src/compiled.ts"

it("reuses a private cache and leaves foreign paths alone", () => {
  const root = mkdtempSync(join(tmpdir(), "compile-"))
  try {
    if (process.getuid === undefined) {
      expect(privateDirectory(root)).toBeUndefined()
      return
    }
    const directory = privateDirectory(root)!
    expect(directory).toBeDefined()
    expect(privateDirectory(root)).toBe(directory)
    chmodSync(directory, 0o775)
    expect(privateDirectory(root)).toBeUndefined()
    chmodSync(directory, 0o700)
    renameSync(directory, join(root, "moved"))
    symlinkSync(join(root, "moved"), directory)
    expect(privateDirectory(root)).toBeUndefined()
    expect(privateDirectory(join(root, "absent"))).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
