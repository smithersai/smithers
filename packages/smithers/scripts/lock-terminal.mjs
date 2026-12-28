// Writes install-terminal.lock.json: every package the terminal installer needs on every platform, by version and hash.
// Run it after a change to the release or the overrides in install-terminal.sh. The daily public install refresh runs
// it when it moves the release.
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const beside = (name) => fileURLToPath(new URL(name, import.meta.url))

/** The package.json that this installer text gives npm. */
export function manifest(installer) {
  const version = installer.match(/^package=@smthrs\/cli@(\S+)$/m)?.[1]
  const text = installer.match(/^manifest='(\{[^]*?\})'$/m)?.[1]
  if (!version || !text) throw Error("install-terminal.sh no longer states its release and manifest")
  return JSON.parse(text.replace("'$version'", version))
}

/** The lockfile npm resolves for that package.json now, without installing or running anything. */
export function resolveLock(installer) {
  const dir = mkdtempSync(join(tmpdir(), "lock-terminal-"))
  try {
    mkdirSync(join(dir, "unused"))
    writeFileSync(join(dir, "unused/package.json"), JSON.stringify({ name: "unused", version: "0.0.0" }))
    writeFileSync(join(dir, "package.json"), JSON.stringify(manifest(installer)))
    const npm = spawnSync("npm", [
      "install", "--package-lock-only", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund",
      "--registry=https://registry.npmjs.org/"
    ], { cwd: dir, encoding: "utf8", shell: process.platform === "win32" })
    if (npm.status !== 0) throw Error("npm could not resolve the terminal: " + (npm.error?.message ?? npm.stderr))
    // npm names a private root after its directory.
    const { name: _, ...lock } = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))
    return JSON.stringify(lock, null, 2) + "\n"
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const lock = resolveLock(readFileSync(beside("install-terminal.sh"), "utf8"))
  writeFileSync(beside("install-terminal.lock.json"), lock)
  console.log("Locked", Object.keys(JSON.parse(lock).packages).length, "packages")
}
