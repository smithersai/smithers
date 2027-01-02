import * as NativeFs from "node:fs"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as Resolution from "../src/internal/NearestRealpath.ts"
import * as SafeFs from "../src/SafeFs.ts"

let root: string
beforeEach(async () => {
  root = await Fs.realpath(await Fs.mkdtemp(Path.join(Os.tmpdir(), "nearest-realpath-")))
})
afterEach(async () => {
  await Fs.rm(root, { recursive: true, force: true })
})
const host: Resolution.Host = {
  realpath: NativeFs.realpathSync,
  dirname: Path.dirname,
  basename: Path.basename,
  resolve: Path.resolve,
  errorCode: SafeFs.errorCode
}

/** Returns the exact thrown value, so a test can check its identity. */
const refusal = (run: () => unknown): unknown => {
  try {
    run()
  } catch (cause) {
    return cause
  }
  throw new Error("expected resolution to fail")
}

describe("nearest existing ancestor resolution", () => {
  it("preserves absent suffixes under a real resolved ancestor", async () => {
    const file = Path.join(root, "regular")
    await Fs.writeFile(file, "file")
    expect(Resolution.resolve(host, Path.join(file, "child"))).toBe(Path.join(file, "child"))
    expect(Resolution.resolve(host, Path.join(root, "missing/child"))).toBe(Path.join(root, "missing/child"))
  })

  it.runIf(process.platform !== "win32")("preserves a native symlink-loop refusal", async () => {
    const loop = Path.join(root, "loop")
    await Fs.symlink("loop", loop)
    expect(() => Resolution.resolve(host, Path.join(loop, "child"))).toThrow(/ELOOP/)
  })

  it.runIf(process.platform !== "win32")("stops at a missing Windows drive root using Windows path policy", () => {
    const windows = { ...host, dirname: Path.win32.dirname, basename: Path.win32.basename, resolve: Path.win32.resolve }
    expect(() => Resolution.resolve(windows, "Z:\\smithers-absent-drive-policy\\child")).toThrow(/ENOENT/)
  })

  it.each(["EACCES", "ELOOP", undefined])("reports a %s failure without trying an ancestor", (code) => {
    const path = Path.join(root, "refused", "child")
    const failure = Object.assign(new Error("resolution refused"), code === undefined ? {} : { code })
    const attempted: Array<string> = []
    const refusing: Resolution.Host = {
      ...host,
      realpath: (candidate) => {
        attempted.push(candidate)
        throw failure
      }
    }
    expect(refusal(() => Resolution.resolve(refusing, path))).toBe(failure)
    expect(attempted).toEqual([path])
  })

  it.each(
    [
      ["Windows", Path.win32, ["Z:\\absent\\child", "Z:\\absent", "Z:\\"]],
      ["POSIX", Path.posix, ["/absent/child", "/absent", "/"]]
    ] as const
  )("reports a missing %s root after trying each ancestor once", (_platform, syntax, ancestors) => {
    const attempted: Array<string> = []
    const missing: Resolution.Host = {
      realpath: (path) => {
        attempted.push(path)
        throw Object.assign(new Error("absent"), { code: "ENOENT", path })
      },
      dirname: syntax.dirname,
      basename: syntax.basename,
      resolve: syntax.resolve,
      errorCode: SafeFs.errorCode
    }
    expect(refusal(() => Resolution.resolve(missing, ancestors[0]))).toMatchObject({
      code: "ENOENT",
      path: ancestors[2]
    })
    expect(attempted).toEqual(ancestors)
  })
})
