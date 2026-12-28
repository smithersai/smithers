import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { test } from "node:test"
import * as I from "../../src/Input.ts"
const digest = (text) => createHash("sha256").update(text).digest("hex")
async function workspace(body) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "targethist-input-")))
  try {
    await body(root)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}
// da318f8be807956a98eadf0aecd6e86c3f36cec6: preserve the committed
// link text as identity even when its target escapes the workspace.
test("link identity differential across absolute, escaping, dangling, cyclic and Unicode targets", async () =>
  workspace(async (root) => {
    const targets = [
      "/sandbox/synthetic-never-read",
      "../../outside.txt",
      "C:/synthetic-tools",
      "\\\\server\\share",
      "missing",
      "alias",
      "./file",
      "δ/😀",
      "a\nb"
    ]
    let seed = 761
    for (let i = 0; i < 100; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      targets.push("../".repeat(seed % 5) + "dir" + seed + "/file")
    }
    for (let i = 0; i < targets.length; i++) {
      const name = "link" + i, target = targets[i]
      await fs.symlink(target, path.join(root, name))
      assert.deepEqual(await I.digestLink(root, name), {
        path: name,
        digest: digest("symlink\0" + target),
        link: target
      })
    }
    assert.deepEqual(await I.digestLink(root, "missing"), { path: "missing", digest: undefined })
  }))
test("changing referent bytes leaves declared-link identity stable; changing link text changes it", async () =>
  workspace(async (root) => {
    await fs.writeFile(path.join(root, "target"), "before")
    await fs.symlink("target", path.join(root, "alias"))
    const before = await I.digestLink(root, "alias")
    await fs.writeFile(path.join(root, "target"), "after")
    assert.deepEqual(await I.digestLink(root, "alias"), before)
    // File-read semantics still notice the changed referent; this is a negative control.
    assert.deepEqual(await I.digestFiles(root, ["alias"]), [{ path: "alias", digest: digest("after") }])
    await fs.unlink(path.join(root, "alias"))
    await fs.symlink("./target", path.join(root, "alias"))
    assert.notEqual((await I.digestLink(root, "alias")).digest, before.digest)
    await assert.rejects(I.digestLink(root, "target"), (e) => e instanceof I.LinkRefused && e.reason === "not-a-link")
  }))
test("declared glob expansion lists outward links without following them into the target", async () =>
  workspace(async (root) => {
    await fs.mkdir(path.join(root, "docs"))
    await fs.writeFile(path.join(root, "docs", "file.md"), "doc")
    await fs.symlink("../../external", path.join(root, "docs", "outward"))
    await fs.symlink("/sandbox/synthetic-never-read", path.join(root, "docs", "absolute"))
    assert.deepEqual(await I.expandGlob(root, "", "docs/**"), ["docs/file.md"])
    assert.deepEqual(await I.expandGlob(root, "", "docs/**", { links: true }), [
      "docs/absolute",
      "docs/file.md",
      "docs/outward"
    ])
    const rows = await I.digestFiles(root, ["docs/absolute", "docs/outward"])
    assert.deepEqual(rows.map((x) => x.link), ["/sandbox/synthetic-never-read", "../../external"])
  }))
