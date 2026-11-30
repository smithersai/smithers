/** Resolve the released GUI build for the workers, local terminal and optional debugger. */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const tar = promisify(execFile)
const products = {
  terminal: { directory: "apps/sh/dist", required: ["index.html", "_headers", "sw.js"] },
  debugger: { directory: "apps/debugger/dist/ui", required: ["index.html"] },
  workbench: { directory: "workbench/dist", required: ["index.html", "_headers", "sw.js", "manifest.webmanifest", "version.json"] },
}

const shaPattern = /^[a-f0-9]{64}$/

export function release(env = process.env) {
  const sha256 = env.SMITHERS_GUI_ASSET_SHA256
  if (!shaPattern.test(sha256 ?? "")) throw new Error("Set SMITHERS_GUI_ASSET_SHA256 to the verified GUI archive digest")
  const tag = env.SMITHERS_GUI_RELEASE
  if (!env.SMITHERS_GUI_ASSET_ARCHIVE && !/^web-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag ?? "")) {
    throw new Error("Set SMITHERS_GUI_RELEASE to a web-* release tag or SMITHERS_GUI_ASSET_ARCHIVE to its local tarball")
  }
  return { sha256, archive: env.SMITHERS_GUI_ASSET_ARCHIVE, tag }
}

/** Alchemy hashes the contents of this exact directory as the Worker's ASSETS binding. */
export function output(product, sha256) {
  if (!Object.hasOwn(products, product)) throw new Error(`Unknown GUI product ${product}`)
  if (!shaPattern.test(sha256)) throw new Error("Invalid GUI release digest")
  return join("dist", "gui", sha256, product)
}

async function validate(directory, required) {
  for (const name of required) {
    const entry = await stat(join(directory, name))
    if (!entry.isFile() || !entry.size) throw new Error(`Missing GUI asset ${name}`)
  }
}

export async function materialize(product, cwd, pin = release()) {
  const destination = resolve(cwd, output(product, pin.sha256))
  const { directory, required } = products[product]
  try {
    await validate(destination, required)
    return destination
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  const parent = dirname(destination)
  await mkdir(parent, { recursive: true })
  const scratch = await mkdtemp(join(parent, ".prepare-"))
  try {
    const archive = join(scratch, "assets.tar.gz")
    if (pin.archive) {
      await copyFile(resolve(pin.archive), archive)
    } else {
      const url = `https://github.com/smithersai/gui/releases/download/${pin.tag}/smithers-browser-assets.tar.gz`
      const response = await fetch(url)
      if (!response.ok || !response.body) throw new Error(`GUI release ${pin.tag} returned HTTP ${response.status}`)
      await pipeline(Readable.fromWeb(response.body), createWriteStream(archive, { flags: "wx" }))
    }
    const hash = createHash("sha256")
    for await (const chunk of createReadStream(archive)) hash.update(chunk)
    if (hash.digest("hex") !== pin.sha256) throw new Error("GUI release archive SHA-256 mismatch")
    await tar("tar", ["-xzf", archive, "-C", scratch, directory])
    const built = join(scratch, directory)
    await validate(built, required)
    try {
      await rename(built, destination)
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error
      await validate(destination, required)
    }
    return destination
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await materialize(process.argv[2], process.cwd()))
}
