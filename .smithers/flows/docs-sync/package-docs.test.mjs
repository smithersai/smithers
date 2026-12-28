import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { matchPackReports, needsInstalledTree } from "./pack-reports.mjs"
import { legacySites } from "./package-docs.mjs"
import { libraryPackages, repoRoot } from "../../../packages/repo-targets/scripts/workspace-packages.mjs"

const pack = promisify(execFile)
const packages = libraryPackages().filter(({ manifest }) => !manifest.private)
let count = 0
const unpublishedClaim = /not (?:yet )?on npm|not (?:yet )?published to npm|not on the npm registry/i
// The retired docs sites answer only with a redirect to a docs folder, which
// drops the page a link named (#3902). Link the docs file on GitHub instead.
const retiredDocsHost = new RegExp(String.raw`https?://(?:${legacySites.map(([slug]) => slug).join("|")})\.smithers\.sh\b`)
const check = ({ dir }, report) => {
  const files = report.files.map(({ path }) => path)
  assert.ok(files.includes("README.md"), `${dir}: README.md missing from tarball`)
  if (existsSync(join(repoRoot, dir, "docs"))) assert.ok(files.some((path) => path.startsWith("docs/")), `${dir}: docs/ missing from tarball`)
  // Every package here is published, and npm shows its README: the pages it
  // ships must not tell readers it is unpublished (#3910).
  for (const path of files.filter((path) => path.endsWith(".md") && !path.endsWith("CHANGELOG.md"))) {
    const text = readFileSync(join(repoRoot, dir, path), "utf8")
    assert.doesNotMatch(text, unpublishedClaim, `${dir}/${path} says a published package is not on npm`)
    assert.doesNotMatch(text, retiredDocsHost, `${dir}/${path} links a retired <slug>.smithers.sh docs site`)
  }
  console.log(`PASS ${dir}`)
  count++
}

// Give npm explicit local directories so one startup serves several packages.
// Keep both the argument list and the number of active pack processes bounded.
const checkBatch = async (cwd, batch) => {
  const paths = batch.map(({ dir }) => `./${dir}`)
  const { stdout } = await pack("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--workspaces=false", "--offline", ...paths], {
    cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024
  })
  const reports = matchPackReports(batch, JSON.parse(stdout))
  for (const [index, entry] of batch.entries()) check(entry, reports[index])
}

// Copy the library tree once, including untracked build outputs, dotfiles
// and nested packages. Do not follow symlinks or modify the live install.
const scratch = needsInstalledTree(packages) ? undefined : mkdtempSync(join(tmpdir(), "smithers-pack-"))
try {
  if (scratch) {
    cpSync(join(repoRoot, "packages"), join(scratch, "packages"), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) => basename(path) !== "node_modules"
    })
  }
  const batchSize = 16
  const concurrency = 4
  const batches = []
  for (let i = 0; i < packages.length; i += batchSize) batches.push(packages.slice(i, i + batchSize))
  for (let offset = 0; offset < batches.length; offset += concurrency) {
    const active = batches.slice(offset, offset + concurrency)
    const results = await Promise.allSettled(active.map((batch) => checkBatch(scratch ?? repoRoot, batch)))
    for (const result of results) if (result.status === "rejected") throw result.reason
  }
  console.log(`${count} published package tarballs passed`)
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true })
}
