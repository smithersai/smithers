import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const app = fileURLToPath(new URL("../", import.meta.url))
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")
const missing = (error) => error?.code === "ENOENT"

async function existing(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (missing(error)) return undefined
    throw error
  }
}

async function regularFile(path) {
  const entry = await existing(path)
  if (!entry) return undefined
  if (!entry.isFile()) throw new Error(`Expected a regular file: ${path}`)
  return readFile(path)
}

async function directory(root, relative) {
  let path = root
  for (const part of relative.split("/")) {
    if (part === ".") continue
    path = join(path, part)
    const stat = await existing(path)
    if (stat && !stat.isDirectory()) throw new Error(`Expected a directory: ${path}`)
    if (!stat) await mkdir(path, { recursive: true })
  }
}

async function collect(root, paths) {
  const files = new Map()
  async function visit(path) {
    const full = join(root, path)
    const stat = await lstat(full)
    if (stat.isDirectory()) {
      for (const child of await readdir(full)) await visit(`${path}/${child}`)
    } else if (stat.isFile()) {
      files.set(path, sha256(await readFile(full)))
    } else {
      throw new Error(`Unsupported GUI source entry: ${path}`)
    }
  }
  for (const path of paths) await visit(path)
  return files
}

// Each declared path is ignored by jj after the original browser source is removed.
// A previous projection may be replaced; an independently edited destination is preserved.
export async function installGuiSources({ destination, source, paths, roots = paths, revision }) {
  const cache = join(destination, ".gui-test-input")
  await directory(destination, ".gui-test-input")
  const receipt = join(cache, "files.json")
  const priorFiles = JSON.parse((await regularFile(receipt))?.toString() ?? '{"files":{}}').files
  const owned = (path) => paths.some((root) => path === root || path.startsWith(root + "/"))
  const previous = Object.fromEntries(Object.entries(priorFiles).filter(([path]) => owned(path)))
  for (const path of [...paths, ...roots, ...Object.keys(previous)]) {
    if (!/^[\w@.()/-]+$/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new Error(`Invalid GUI test input path: ${path}`)
    }
  }
  const files = await collect(source, roots)
  for (const path of files.keys()) {
    if (!owned(path)) throw new Error(`GUI source is outside the declared test inputs: ${path}`)
  }
  const scratch = await mkdtemp(join(cache, "install-"))
  try {
    const changes = []
    for (const path of new Set([...files.keys(), ...Object.keys(previous)])) {
      await directory(destination, dirname(path))
      const bytes = await regularFile(join(destination, path))
      const current = bytes && sha256(bytes)
      const next = files.get(path)
      if (current === next) continue
      if (current !== undefined && current !== previous[path]) throw new Error(`GUI test input has local edits: ${path}`)
      changes.push({ path, next, current })
    }
    for (const [index, { path, next, current }] of changes.entries()) {
      const target = join(destination, path)
      if (next === undefined) {
        await rm(target, { force: true })
      } else {
        const staged = join(scratch, String(index))
        await copyFile(join(source, path), staged, constants.COPYFILE_FICLONE)
        if (current === undefined) {
          try {
            await link(staged, target)
          } catch (error) {
            if (error.code !== "EEXIST" || sha256(await regularFile(target)) !== next) throw error
          }
        } else {
          await rename(staged, target)
        }
      }
    }
    const nextReceipt = join(scratch, "receipt")
    await writeFile(nextReceipt, JSON.stringify({ revision, files: Object.fromEntries(files) }))
    await rename(nextReceipt, receipt)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function ensureGuiTestInput() {
  const pin = JSON.parse(await readFile(join(app, "infra/gui-source.json"), "utf8"))
  if (!/^[a-f0-9]{40}$/.test(pin.revision) || !/^[a-f0-9]{64}$/.test(pin.sha256)) throw new Error("Invalid GUI source pin")
  const scratch = await mkdtemp(join(tmpdir(), "smithers-gui-input-"))
  try {
    const local = process.env.SMITHERS_GUI_SOURCE_ARCHIVE
    const cache = join(tmpdir(), `smithers-gui-${pin.sha256}.tar.gz`)
    const archive = local || cache
    if (!local && !await existing(cache)) {
      const download = join(scratch, "download.tar.gz")
      execFileSync("curl", ["--fail", "--location", "--silent", "--show-error", "--output", download,
        `https://codeload.github.com/smithersai/gui/tar.gz/${pin.revision}`])
      if (sha256(await readFile(download)) !== pin.sha256) throw new Error("Downloaded GUI source checksum mismatch")
      await rename(download, cache)
    }
    const bytes = await readFile(archive)
    if (sha256(bytes) !== pin.sha256) throw new Error("GUI source checksum mismatch")
    const verified = join(scratch, "verified.tar.gz")
    await writeFile(verified, bytes, { mode: 0o400 })
    execFileSync("tar", ["-xzf", verified, "-C", scratch, "--strip-components", "3", `gui-${pin.revision}/web/workbench`])
    const paths = (await readFile(join(app, ".gitignore"), "utf8")).split("\n")
      .filter((line) => line.startsWith("/") && line !== "/.gui-test-input").map((line) => line.slice(1))
    const roots = ["src", "plugins", "dev", "public", "tests", "e2e", "index.html", "vite.config.ts",
      "playwright.config.ts", "playwright.progress.config.ts"]
    await installGuiSources({ destination: app, source: scratch, paths, roots, revision: pin.revision })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await ensureGuiTestInput()
