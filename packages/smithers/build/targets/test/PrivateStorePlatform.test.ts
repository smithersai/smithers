import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { expect, it } from "vitest"
import * as Store from "../src/internal/PrivateStore.ts"

it.runIf(process.platform !== "win32")(
  "restricts existing Unix store modes and skips unsupported Windows chmod",
  () => {
    const directory = Fs.mkdtempSync(Path.join(Os.tmpdir(), "private-store-platform-"))
    try {
      Fs.chmodSync(directory, 0o755)
      expect(Store.ensure(directory, Fs, "win32")).toBe(Fs.realpathSync(directory))
      expect(Fs.statSync(directory).mode & 0o777).toBe(0o755)
      expect(Store.ensure(directory, Fs, "linux")).toBe(Fs.realpathSync(directory))
      expect(Fs.statSync(directory).mode & 0o777).toBe(0o700)
    } finally {
      Fs.rmSync(directory, { recursive: true, force: true })
    }
  }
)

it.each(["none", "collection", "store"])("flushes collection before store and closes after %s failure", (failure) => {
  const directory = Path.join(Os.tmpdir(), "review")
  const collection = Path.join(directory, "findings")
  const calls: Array<string> = []
  const refused = new Error("directory sync refused")
  const io = {
    constants: Fs.constants,
    openSync: (path: Fs.PathLike, flags: string | number) => {
      expect(flags).toBe(Fs.constants.O_RDONLY | Fs.constants.O_DIRECTORY)
      expect([directory, collection]).toContain(path)
      const fd = path === collection ? 41 : 42
      calls.push(`open ${fd}`)
      return fd
    },
    fsyncSync: (fd: number) => {
      calls.push(`sync ${fd}`)
      if ((fd === 41 ? "collection" : "store") === failure) throw refused
    },
    closeSync: (fd: number) => {
      calls.push(`close ${fd}`)
    }
  }
  Store.syncRecordDirectories(directory, collection, io, "win32")
  expect(calls).toEqual([])
  const flush = () => Store.syncRecordDirectories(directory, collection, io, "linux")
  if (failure === "none") flush()
  else expect(flush).toThrow(refused)
  expect(calls).toEqual([
    "open 41",
    "sync 41",
    "close 41",
    ...(failure === "collection" ? [] : ["open 42", "sync 42", "close 42"])
  ])
})
