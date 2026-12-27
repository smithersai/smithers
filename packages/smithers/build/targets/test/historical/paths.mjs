import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { test } from "node:test"
import * as O from "../../src/internal/GeneratorOutputPath.ts"
import * as N from "../../src/internal/NearestRealpath.ts"

const nativeHost = {
  realpath: fs.realpathSync,
  dirname: path.dirname,
  basename: path.basename,
  resolve: path.resolve,
  errorCode: (e) => e?.code
}
test("nearest ancestor resolves real symlinks while retaining missing suffixes and ENOTDIR", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "targethist-path-"))
  try {
    fs.mkdirSync(path.join(root, "actual"))
    fs.symlinkSync("actual", path.join(root, "link"), "dir")
    assert.equal(
      N.resolve(nativeHost, path.join(root, "link", "new", "leaf")),
      path.join(fs.realpathSync(root), "actual", "new", "leaf")
    )
    fs.writeFileSync(path.join(root, "plain"), "x")
    assert.equal(
      N.resolve(nativeHost, path.join(root, "plain", "missing")),
      path.join(fs.realpathSync(root), "plain", "missing")
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
test("non-missing filesystem errors propagate with identity; missing root cannot loop", () => {
  for (const code of ["EACCES", "EIO", "ELOOP", "EPERM"]) {
    const fault = Object.assign(new Error("injected faulty host"), { code })
    let calls = 0
    assert.throws(() =>
      N.resolve({
        ...nativeHost,
        realpath: () => {
          calls++
          throw fault
        }
      }, "/root/leaf"), (e) => e === fault)
    assert.equal(calls, 1)
  }
  const fault = Object.assign(new Error("missing root"), { code: "ENOENT" })
  let calls = 0
  assert.throws(() =>
    N.resolve({
      ...nativeHost,
      realpath: () => {
        calls++
        throw fault
      }
    }, "/"), (e) => e === fault)
  assert.equal(calls, 1)
})
test("lexical confinement on POSIX and Windows refuses traversal, sibling prefixes and absolute escapes", () => {
  for (
    const [syntax, root, other] of [[path.posix, "/workspace", "/elsewhere"], [
      path.win32,
      "C:\\workspace",
      "D:\\elsewhere"
    ]]
  ) {
    const host = {
      resolve: syntax.resolve,
      inside: (a, b) => {
        const rel = syntax.relative(a, b)
        return rel === "" || (!rel.startsWith(".." + syntax.sep) && rel !== ".." && !syntax.isAbsolute(rel))
      }
    }
    for (const input of ["out/file", "./out/../result", ".", root]) {
      assert.equal(O.resolve(host, root, input), syntax.resolve(root, input))
    }
    for (const input of ["../escape", "../../escape", other, root + "-sibling/file"]) {
      assert.throws(() => O.resolve(host, root, input), /escapes the workspace/)
    }
  }
})
test("2,000 generated traversal paths compare lexical production guard against segment-stack oracle", () => {
  const root = "/workspace", host = { resolve: path.posix.resolve, inside: (a, b) => b === a || b.startsWith(a + "/") }
  let seed = 799
  const random = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % n
  }
  const parts = ["a", "b", "..", ".", "deep", ""]
  for (let i = 0; i < 2000; i++) {
    const input = Array.from({ length: 1 + random(12) }, () => parts[random(parts.length)]).join("/")
    const absolute = input.startsWith("/"), stack = absolute ? [] : ["workspace"]
    for (const piece of input.split("/")) {
      if (piece === "..") stack.pop()
      else if (piece !== "" && piece !== ".") stack.push(piece)
    }
    const expected = "/" + stack.join("/"), allowed = stack[0] === "workspace"
    if (allowed) assert.equal(O.resolve(host, root, input), expected, input)
    else assert.throws(() => O.resolve(host, root, input), /escapes/)
  }
})
