import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { installGuiSources } from "./gui-test-input.mjs"

test("GUI input supports concurrent preparation, version upgrades and removed files while preserving local edits and host contracts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "gui-projection-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const destination = join(root, "host"), source = join(root, "gui")
  for (const base of [source, destination]) await mkdir(join(base, "src"), { recursive: true })
  await writeFile(join(destination, "src/contract.ts"), "host")
  await mkdir(join(source, "src/views"))
  const path = "src/views/app.ts"
  await writeFile(join(source, path), "one")
  const install = (revision) => installGuiSources({ destination, source, paths: ["src/views"], revision })
  await Promise.all([install("one"), install("one")])
  assert.equal(await readFile(join(destination, path), "utf8"), "one")
  await writeFile(join(source, path), "two")
  await install("two")
  assert.equal(await readFile(join(destination, path), "utf8"), "two")
  await writeFile(join(destination, path), "edited")
  await assert.rejects(install("two"), /local edits/)
  assert.equal(await readFile(join(destination, path), "utf8"), "edited")
  await writeFile(join(destination, path), "two")
  await rm(join(source, path))
  await install("three")
  await assert.rejects(readFile(join(destination, path)), { code: "ENOENT" })
  assert.equal(await readFile(join(destination, "src/contract.ts"), "utf8"), "host")
  await symlink(join(destination, "src/contract.ts"), join(source, path))
  await assert.rejects(install("four"), /Unsupported GUI source entry/)
})

test("a new GUI path needs an explicit ownership rule", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "gui-ownership-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, "gui"), destination = join(root, "core")
  await mkdir(join(source, "src"), { recursive: true })
  await mkdir(destination)
  await writeFile(join(source, "src/new-view.ts"), "gui")
  await assert.rejects(installGuiSources({
    destination, source, roots: ["src"], paths: ["src/known-view.ts"], revision: "new",
  }), /outside the declared test inputs/)
  await assert.rejects(readFile(join(destination, "src/new-view.ts")), { code: "ENOENT" })
})


test("an archive with a different digest cannot supply test code", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gui-archive-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const archive = join(dir, "different.tar.gz")
  await writeFile(archive, "different release")
  assert.throws(() => execFileSync(process.execPath, [fileURLToPath(new URL("./gui-test-input.mjs", import.meta.url))], {
    env: { ...process.env, SMITHERS_GUI_SOURCE_ARCHIVE: archive }, stdio: "pipe",
  }), /GUI source checksum mismatch/)
})
