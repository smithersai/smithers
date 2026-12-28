/** A retained CI checkout has its own files, including when a writer still holds one open. */
import * as Fs from "node:fs/promises"
import * as Net from "node:net"
import * as Os from "node:os"
import * as Path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as KeptCheckout from "../src/internal/KeptCheckout.ts"

describe("copy a finished CI checkout", () => {
  let base: string
  let source: string
  let kept: string

  beforeEach(async () => {
    base = await Fs.mkdtemp(Path.join(Os.tmpdir(), "kept-"))
    source = Path.join(base, "tree")
    kept = Path.join(base, "copy")
    await Fs.mkdir(source)
  })

  afterEach(async () => {
    await Fs.rm(base, { recursive: true, force: true })
  })

  it("preserves empty files and nested outputs on both sides of the small-file limit", async () => {
    const dir = Path.join(source, "dist")
    await Fs.mkdir(dir)
    const sizes = [0, 64 * 1024, 64 * 1024 + 1]
    for (const size of sizes) {
      const path = Path.join(dir, String(size))
      await Fs.writeFile(path, Buffer.alloc(size, 42))
      await Fs.utimes(path, 1000, 1000)
    }
    await KeptCheckout.copy(source, kept)
    for (const size of sizes) {
      const path = Path.join(kept, "dist", String(size))
      expect((await Fs.stat(path)).mtimeMs).toBe(1_000_000)
      expect((await Fs.readFile(path)).equals(Buffer.alloc(size, 42))).toBe(true)
    }
  })

  it.skipIf(process.platform === "win32")("isolates open writers and preserves link text and modes", async () => {
    const file = Path.join(source, "tool")
    const writer = await Fs.open(file, "w")
    try {
      await writer.write("before")
      await Fs.chmod(file, 0o555)
      await Fs.link(file, Path.join(source, "other"))
      await Fs.symlink("../missing", Path.join(source, "link"))
      await KeptCheckout.copy(source, kept)
      await writer.write("after")
      expect(await Fs.readFile(file, "utf8")).toBe("beforeafter")
      expect(await Fs.readFile(Path.join(kept, "tool"), "utf8")).toBe("before")
      expect(await Fs.readFile(Path.join(kept, "other"), "utf8")).toBe("before")
      expect((await Fs.stat(Path.join(kept, "tool"))).mode & 0o777).toBe(0o555)
      expect(await Fs.readlink(Path.join(kept, "link"))).toBe("../missing")
    } finally {
      await writer.close()
    }
  })

  it.skipIf(process.platform === "win32")("rejects a socket instead of silently exporting a partial tree", async () => {
    const socket = Net.createServer()
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject)
        socket.listen(Path.join(source, "ipc"), resolve)
      })
      await expect(KeptCheckout.copy(source, kept)).rejects.toMatchObject({ code: "ERR_FS_CP_SOCKET" })
    } finally {
      socket.close()
    }
  })
})
