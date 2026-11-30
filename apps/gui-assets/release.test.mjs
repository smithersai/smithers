import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { materialize, output, release } from "./release.mjs"

test("install, share and reuse an offline GUI archive only after verification", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "gui-host-release-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const client = join(cwd, "apps/debugger/dist/ui")
  await mkdir(client, { recursive: true })
  await writeFile(join(client, "index.html"), "<title>Debugger</title>")
  const archive = join(cwd, "release.tgz")
  execFileSync("tar", ["-czf", archive, "-C", cwd, "apps/debugger/dist/ui"])
  const digest = createHash("sha256").update(await readFile(archive)).digest("hex")
  const pin = release({ SMITHERS_GUI_ASSET_SHA256: digest, SMITHERS_GUI_ASSET_ARCHIVE: archive })
  const wrong = { ...pin, sha256: "0".repeat(64) }
  await assert.rejects(materialize("debugger", cwd, wrong), /SHA-256 mismatch/)
  assert.deepEqual(await readdir(join(cwd, "dist/gui", wrong.sha256)), [])
  await assert.rejects(materialize("workbench", cwd, pin))
  const paths = await Promise.all([materialize("debugger", cwd, pin), materialize("debugger", cwd, pin)])
  assert.deepEqual(paths, [join(cwd, output("debugger", digest)), join(cwd, output("debugger", digest))])
  assert.equal(await readFile(join(paths[0], "index.html"), "utf8"), "<title>Debugger</title>")
  await rm(archive)
  assert.equal(await materialize("debugger", cwd, pin), paths[0])
})

test("release settings require a full digest and a web release tag or an archive", () => {
  assert.throws(() => release({}), /ASSET_SHA256/)
  assert.throws(() => release({ SMITHERS_GUI_ASSET_SHA256: "1".repeat(64), SMITHERS_GUI_RELEASE: "../x" }), /RELEASE/)
  assert.equal(release({ SMITHERS_GUI_ASSET_SHA256: "1".repeat(64), SMITHERS_GUI_RELEASE: "web-1.2.3" }).tag, "web-1.2.3")
  assert.throws(() => output("terminal", "../wrong"), /digest/)
  assert.throws(() => output("unknown", "1".repeat(64)), /Unknown GUI product/)
})
