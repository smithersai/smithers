/**
 * The toolchain drift gate.
 *
 * `.smithers/WORKSPACE.ts` declares the Node and Bun runtimes and the pnpm
 * version once. Other files spell the same facts in their own syntax:
 * package.json (`engines`, `packageManager`, `devDependencies.pnpm`), flake.nix (the Node, pnpm,
 * Bun and jj archives it fetches by digest), `.node-version` (the exact Node every
 * environment runs), and the generated CI workflows (the releases the runners
 * install). This gate reports every disagreement with the declaration.
 *
 * Rust has the same shape with a different source: `rust-toolchain.toml` pins
 * the one channel, and every workflow, script and image that names a Rust
 * release must name that one. `rustFindings` is that comparison.
 *
 * The prepared microVM environment installs the releases the
 * `Environment.Toolchain` row of `.smithers/target-index.json` pins;
 * `environmentFindings` holds that row to the same sources.
 *
 * An action is a tool the runner downloads and executes too, so
 * `actionFindings` holds every `uses:` in a workflow to one commit or image
 * digest.
 *
 * Run as `node packages/repo-targets/contracts/check-toolchain-pins.mjs`; `findings` is the pure
 * comparison the test drives with fixtures.
 */
import { readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { compare, floorOf } from "./require-toolchain.mjs"
import { isMain, repoRoot } from "../scripts/workspace-packages.mjs"

// The generator quotes both keys and values. Keep empty inputs on their
// own line so they cannot borrow a value from the next input.
const inlinePins = (text, key) => {
  const pattern = new RegExp(String.raw`(?:^|[{,])[ \t]*["']?${key}["']?:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#,}]*))`, "gm")
  return Array.from(text.matchAll(pattern), ([, double, single, bare]) => double ?? single ?? bare)
}

// Check each generated step separately. An empty pin represents a setup
// without its required input, or a workflow with no pins for this tool.
const setupPins = (ci, action, key) => {
  const pins = ci.split(/^[ \t]*-[ \t]+/m).flatMap((step) => {
    const values = inlinePins(step, key)
    if (values.length === 0 && inlinePins(step, "uses").some((use) => use.startsWith(`${action}@`))) return [""]
    return values
  })
  return pins.length === 0 ? [""] : pins
}

/** The file that holds the one Node release every environment runs. */
export const nodeVersionFile = ".node-version"

/** Whether an exact release satisfies the declared `>=` requirement within its major. */
export const satisfies = (release, requirement) => {
  const floor = floorOf(requirement)
  const version = floorOf(release)
  return version[0] === floor[0] && compare(version, floor) >= 0
}

/**
 * The disagreements between the workspace declaration and the other files,
 * each one line naming the file and both values. Empty means in sync.
 */
export const findings = ({ workspace, packageJson, flake, ci, nodeVersion }) => {
  const out = []
  const { runtime, packageManager, bunRuntime } = workspace
  const manifest = JSON.parse(packageJson)
  const expectedManager = `pnpm@${packageManager.version}`
  if (manifest.packageManager !== expectedManager) {
    out.push(`package.json packageManager is ${JSON.stringify(manifest.packageManager)}; WORKSPACE.ts declares ${expectedManager}`)
  }
  // A runner bootstrap can embed its random install directory in the pnpm
  // launcher. Workspace commands need a local, lockfile-backed executable.
  const localManager = manifest.devDependencies?.pnpm
  if (localManager !== packageManager.version) {
    out.push(`package.json devDependencies.pnpm is ${JSON.stringify(localManager)}; WORKSPACE.ts declares ${expectedManager}`)
  }
  if (manifest.engines?.node !== runtime.version) {
    out.push(`package.json engines.node is ${JSON.stringify(manifest.engines?.node)}; WORKSPACE.ts declares ${runtime.version}`)
  }
  if (manifest.engines?.bun !== bunRuntime.version) {
    out.push(`package.json engines.bun is ${JSON.stringify(manifest.engines?.bun)}; WORKSPACE.ts declares ${bunRuntime.version}`)
  }
  // The flake fetches each release itself. A nixpkgs attribute such as
  // `pkgs.nodejs_26` or `pkgs.bun` is whatever flake.lock resolves, which this
  // gate cannot read: an assertion on `pkgs.bun.version` passed here while
  // `nix develop` failed on it.
  for (const [name, version, source] of [
    ["nodejs", nodeVersion.trim(), nodeVersionFile],
    ["pnpm", packageManager.version, "WORKSPACE.ts"],
    ["bun", workspace.bunVersion, "WORKSPACE.ts"],
    ["jujutsu", workspace.jjVersion, "WORKSPACE.ts"]
  ]) {
    const pins = [...flake.matchAll(new RegExp(`pname = "${name}";\\s*version = "([^"]+)"`, "g"))]
    if (pins.length === 0) out.push(`flake.nix pins no ${name} archive (expected pname = "${name}"; version = "...")`)
    for (const [, pin] of pins) {
      if (pin !== version) out.push(`flake.nix pins ${name} ${pin}; ${source} declares ${version}`)
    }
    for (const [use] of flake.matchAll(new RegExp(`\\bpkgs\\.${name}(?:_\\d+)?\\b`, "g"))) {
      out.push(`flake.nix uses ${use}, which moves with flake.lock; use the pinned ${name} archive`)
    }
  }
  // The Node the runners install is `.node-version`, which every other
  // environment reads too: `.github/scripts/ci/cloud.sh` bootstraps from it and fnm,
  // nvm and asdf read it on a developer's machine. So ci.yml must point at that
  // file and carry no literal of its own, and the file must hold one exact
  // release at or above the declared floor. A literal in the workflow is the
  // drift this gate exists to stop: it is how ci.yml came to install 22.19.0
  // while the Cloud bootstrap downloaded 24.21.0.
  for (const file of setupPins(ci, "actions/setup-node", "node-version-file")) {
    if (!file) out.push("ci.yml sets up node without node-version-file")
    else if (file !== nodeVersionFile) out.push(`ci.yml reads node from ${file}; the repository pins ${nodeVersionFile}`)
  }
  for (const release of inlinePins(ci, "node-version")) {
    out.push(`ci.yml pins node ${release} inline; it must read ${nodeVersionFile}`)
  }
  if (!/^\d+\.\d+\.\d+$/.test(nodeVersion.trim())) {
    out.push(`${nodeVersionFile} must hold one exact Node release as x.y.z; it holds ${JSON.stringify(nodeVersion)}`)
  } else if (compare(floorOf(nodeVersion.trim()), floorOf(runtime.version)) < 0) {
    out.push(`${nodeVersionFile} pins node ${nodeVersion.trim()}; WORKSPACE.ts declares ${runtime.version}`)
  }
  for (const release of setupPins(ci, "oven-sh/setup-bun", "bun-version")) {
    if (!release) {
      out.push("ci.yml sets up bun without bun-version")
      continue
    }
    if (!/^\d+\.\d+\.\d+/.test(release) || !satisfies(release, bunRuntime.version)) {
      out.push(`ci.yml installs bun ${release}; WORKSPACE.ts declares ${bunRuntime.version}`)
    }
    if (release !== workspace.bunVersion) out.push(`ci.yml pins bun ${release}; WORKSPACE.ts declares ${workspace.bunVersion}`)
  }
  const jjPins = [...ci.matchAll(/jj-cli@([^"\s]+)/g)]
  if (jjPins.length === 0) out.push("ci.yml installs no jj-cli release")
  for (const [, release] of jjPins) {
    if (release !== workspace.jjVersion) out.push(`ci.yml installs jj ${release}; WORKSPACE.ts declares ${workspace.jjVersion}`)
  }
  return out
}

/**
 * The places a Rust release is spelled: `rustup toolchain install <release>...`,
 * `cargo +<release>`, `rustup run <release>`, a `rust:<release>-` image, and
 * `RUSTUP_TOOLCHAIN` or `toolchain:` values.
 */
const rustPins = [
  /toolchain install((?:\s+'?\d[\w.-]*'?)+)/g,
  /cargo \+(\d[\w.-]*)/g,
  /rustup",? "?run"?,? "?(\d[\w.-]*)/g,
  /\brust:(\d[\w.]*)-/g,
  /RUSTUP_TOOLCHAIN"?[:=]\s*"?(\d[\w.-]*)/g,
  /\btoolchain: "(\d[\w.-]*)"/g
]

/** The files outside `.github/workflows` that name a Rust release. */
export const rustPinFiles = ["PACKAGE.ts", ".github/scripts/ci/cloud.sh"]

/**
 * Every Rust release `files` (path to text) names that is not the channel
 * `toolchain` (the text of rust-toolchain.toml) pins, one line each.
 */
export const rustFindings = ({ toolchain, files }) => {
  const channel = /^channel = "([^"]*)"/m.exec(toolchain)?.[1]
  if (channel === undefined || !/^\d+\.\d+\.\d+$/.test(channel)) {
    return [`rust-toolchain.toml must pin one exact release as x.y.z; it pins ${JSON.stringify(channel)}`]
  }
  const out = []
  for (const [path, text] of Object.entries(files)) {
    for (const pattern of rustPins) {
      for (const match of text.matchAll(pattern)) {
        for (const release of match[1].replaceAll("'", "").trim().split(/\s+/)) {
          if (release !== channel) out.push(`${path} names Rust ${release}; rust-toolchain.toml pins ${channel}`)
        }
      }
    }
  }
  return out
}

/** A `uses:` a later push cannot change: a commit, an image digest, or a file of this repository. */
const fixedAction = /^(?:[\w.-]+\/[\w./-]+@[0-9a-f]{40}|docker:\/\/[^\s@]+@sha256:[0-9a-f]{64}|\.\/\S+)$/

/**
 * Every `uses:` in `workflows` (path to text) that names a tag or a branch,
 * one line each. Whoever can move that ref runs code in this repository's CI
 * with the job's token.
 */
export const actionFindings = (workflows) =>
  Object.entries(workflows).flatMap(([path, text]) =>
    [...text.matchAll(/^[ \t]*(?:-[ \t]+)?["']?uses["']?:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#]*))/gm)]
      .map(([, double, single, bare]) => double ?? single ?? bare)
      .filter((action) => !fixedAction.test(action))
      .map((action) => `${path} uses ${action || "no action"}; pin it to a 40-character commit SHA`)
  )

/**
 * The disagreements between the index's one `Environment.Toolchain` row and
 * the files that pin the same releases: `.node-version`, WORKSPACE.ts (pnpm,
 * bun, jj), the Go release CI installs (`go-version` in ci.yml) and
 * rust-toolchain.toml.
 */
export const environmentFindings = ({ index, workspace, nodeVersion, ci, toolchain }) => {
  const rows = JSON.parse(index).filter((row) => row.rule === "Environment.Toolchain")
  if (rows.length !== 1) return [`.smithers/target-index.json has ${rows.length} Environment.Toolchain rows; expected one`]
  const { label, toolchain: pins } = rows[0]
  const out = []
  const expect = (tool, version, source) => {
    const pinned = pins?.downloads?.[tool]?.version
    if (pinned !== version) out.push(`${label} pins ${tool} ${pinned}; ${source} pins ${version}`)
  }
  expect("node", nodeVersion.trim(), nodeVersionFile)
  expect("pnpm", workspace.packageManager.version, "WORKSPACE.ts")
  expect("bun", workspace.bunVersion, "WORKSPACE.ts")
  expect("jj", workspace.jjVersion, "WORKSPACE.ts")
  for (const release of setupPins(ci, "actions/setup-go", "go-version")) {
    if (!release) out.push("ci.yml sets up go without go-version")
    else expect("go", release, ".github/workflows/ci.yml")
  }
  const channel = /^channel = "([^"]*)"/m.exec(toolchain)?.[1]
  if (pins?.rust?.channel !== channel) out.push(`${label} pins Rust ${pins?.rust?.channel}; rust-toolchain.toml pins ${channel}`)
  for (const key of ["components", "targets"]) {
    const listed = new RegExp(`^${key} = \\[([^\\]]*)\\]`, "m").exec(toolchain)
    const expected = (listed?.[1] ?? "").split(",").map((item) => item.trim().replaceAll(/["']/g, "")).filter(Boolean).sort()
    const declared = [...(pins?.rust?.[key] ?? [])].sort()
    if (JSON.stringify(declared) !== JSON.stringify(expected)) {
      out.push(`${label} pins Rust ${key} ${declared.join(",")}; rust-toolchain.toml pins ${expected.join(",")}`)
    }
  }
  return out
}

/** Reads the files of the real repository and compares them. */
export const check = async (root = repoRoot) => {
  const workspace = await import(pathToFileURL(resolve(root, ".smithers/WORKSPACE.ts")).href)
  const workflows = Object.fromEntries(readdirSync(resolve(root, ".github/workflows")).map((name) => {
    const path = `.github/workflows/${name}`
    return [path, readFileSync(resolve(root, path), "utf8")]
  }))
  const ci = ["ci.yml", "platform.yml"].map((file) => workflows[`.github/workflows/${file}`]).join("\n")
  return findings({
    workspace,
    packageJson: readFileSync(resolve(root, "package.json"), "utf8"),
    flake: readFileSync(resolve(root, "flake.nix"), "utf8"),
    ci,
    nodeVersion: readFileSync(resolve(root, nodeVersionFile), "utf8")
  }).concat(rustFindings({
    toolchain: readFileSync(resolve(root, "rust-toolchain.toml"), "utf8"),
    files: {
      ...workflows,
      ...Object.fromEntries(rustPinFiles.map((path) => [path, readFileSync(resolve(root, path), "utf8")]))
    }
  })).concat(actionFindings(workflows)).concat(environmentFindings({
    index: readFileSync(resolve(root, ".smithers/target-index.json"), "utf8"),
    workspace,
    nodeVersion: readFileSync(resolve(root, nodeVersionFile), "utf8"),
    ci,
    toolchain: readFileSync(resolve(root, "rust-toolchain.toml"), "utf8")
  }))
}

if (isMain(import.meta)) {
  const drift = await check()
  if (drift.length > 0) {
    process.stderr.write(`toolchain pins drift from .smithers/WORKSPACE.ts or rust-toolchain.toml:\n${drift.map((line) => `  ${line}`).join("\n")}\n`)
    process.exit(1)
  }
  process.stdout.write("toolchain pins agree with .smithers/WORKSPACE.ts and rust-toolchain.toml\n")
}
