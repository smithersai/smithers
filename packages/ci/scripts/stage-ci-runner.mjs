/**
 * Package the Linux x64 tools for a generated GitHub job from a trusted, clean
 * npm installation. The general CLI, agents and interactive UI stay on the
 * packaging host. See docs/operations/runner-archive.md for the support boundary.
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync
} from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"

// The bundles still resolve addresses relative to their original package.
// Keep the manifests for these origins, even for packages with all code inlined.
const packages = [
  "@smthrs/build",
  "@smthrs/build-cli",
  "@smthrs/cli",
  "@smthrs/core",
  "@smthrs/flow",
  "@smthrs/plan",
  "@smthrs/platform-node",
  "@smthrs/registry",
  "@smthrs/targets",
  "@esbuild/linux-x64",
  "effect",
  "esbuild",
  "jsonc-parser",
  "smithers-ci",
  "tsx",
  "undici"
]

// Retain the native read recorder and external modules the bundles load at
// runtime. Copying just the two bundles can silently disable observed reuse.
const runtime = [
  "@smthrs/cli/bin",
  "@smthrs/cli/dist/bundle-build",
  "@smthrs/cli/dist/esm/internal/NodeVersion.js",
  "@smthrs/cli/dist/esm/Version.js",
  "@smthrs/build-cli/native/out/linux-x64/smthrs-observe",
  "@smthrs/build-cli/dist/esm/internal/ObservedReads.js",
  "@smthrs/platform-node/bin/linux-x64/smithers-jj-export",
  "smithers-ci/bin",
  "smithers-ci/dist/bundle",
  "smithers-ci/dist/esm/cli/Restart.js",
  "smithers-ci/dist/esm/cli/Signals.js",
  "jsonc-parser/lib",
  "tsx/dist",
  "esbuild/lib",
  "@esbuild/linux-x64/bin/esbuild"
]

const [prefix, destination, extra] = process.argv.slice(2)
if (!prefix || !destination || extra !== undefined) {
  throw new Error("Usage: node scripts/stage-ci-runner.mjs INSTALL_PREFIX NEW_ARCHIVE.tar.gz")
}
if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Requires Linux x64")

const source = join(realpathSync(prefix), "node_modules")
const parent = realpathSync(dirname(resolve(destination)))
const archive = join(parent, basename(destination))
if (parent === source || parent.startsWith(source + sep)) throw new Error("Choose a destination outside node_modules")
if (existsSync(archive)) throw new Error("Archive already exists")

const input = (name) => {
  const path = join(source, name)
  if (lstatSync(path).isSymbolicLink() || realpathSync(path) !== path) throw new Error("Linked input: " + name)
  return path
}

const temporary = mkdtempSync(join(parent, ".ci-runner-"))
try {
  const modules = join(temporary, "node_modules")
  let files = 0
  const copy = (name) => {
    const from = input(name)
    const stat = lstatSync(from)
    if (stat.isDirectory()) {
      for (const child of readdirSync(from)) {
        if (child !== "node_modules" && !child.endsWith(".map")) copy(join(name, child))
      }
      return
    }
    if (!stat.isFile()) throw new Error("Expected a regular file: " + name)
    const to = join(modules, name)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
    chmodSync(to, (stat.mode & 0o111) === 0 ? 0o644 : 0o755)
    files++
  }
  const versions = {}
  for (const name of packages) {
    const manifest = join(name, "package.json")
    copy(manifest)
    const pkg = JSON.parse(readFileSync(join(modules, manifest), "utf8"))
    if (pkg.name !== name || !pkg.version) throw new Error("Unexpected package: " + name)
    versions[name] = pkg.version
    for (const file of readdirSync(input(name))) {
      if (/^(?:NOTICE|LICENSE|COPYING)(?:\..*)?$/i.test(file)) copy(join(name, file))
    }
  }
  const version = versions["smithers-ci"]
  if (versions["@smthrs/cli"] !== version || versions["@smthrs/build-cli"] !== version) {
    throw new Error("Install matching releases of smithers-ci, @smthrs/cli and @smthrs/build-cli")
  }
  for (const name of runtime) copy(name)
  for (const entry of ["@smthrs/cli/dist/bundle-build/bin.js", "smithers-ci/dist/bundle/cli.js"]) {
    if (!lstatSync(join(modules, entry)).isFile()) throw new Error("Missing bundle: " + entry)
  }
  const bin = join(modules, ".bin")
  mkdirSync(bin)
  symlinkSync("../@smthrs/cli/bin/smithers.mjs", join(bin, "smthrs"))
  symlinkSync("../smithers-ci/bin/smithers-ci.mjs", join(bin, "smithers-ci"))
  const output = join(temporary, "runner.tar.gz")
  execFileSync("tar", [
    "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "--mode=u+rwX,go+rX,go-w",
    "-czf", output, "-C", temporary, "node_modules"
  ], { env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } })
  const bytes = readFileSync(output)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  // Publish the complete archive atomically. A concurrent pack cannot replace it.
  linkSync(output, archive)
  console.log(JSON.stringify({ version, files, bytes: bytes.length, sha256, versions }))
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
