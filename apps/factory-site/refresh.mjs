// Validate two independently generated public exports. Never run or publish candidate code here.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, statSync, writeFileSync } from "node:fs"
import { releases, validate } from "./explorer.mjs"

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
const requireCheck = (value, message) => {
  if (!value) throw new Error(message)
}

function git(cwd, ...args) {
  const result = spawnSync("git", ["--no-optional-locks", "--no-replace-objects", ...args], {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" }
  })
  requireCheck(result.status === 0, "Check the full repository history and the reviewed revisions.")
  return result.stdout
}

function load(bytes, product) {
  try {
    const parsed = JSON.parse(bytes)
    validate(product, parsed)
    return parsed
  } catch {
    // The parser, test assertions and raw Git errors may quote unpublished source.
    throw new Error("Invalid public recording. Check the product, profiles, demo, checks and output hashes.")
  }
}

function exportsFor(first, second) {
  const [a, b] = [first, second].map((file) => statSync(file))
  requireCheck(a.isFile() && b.isFile() && a.size <= 4 * 1024 * 1024 && b.size === a.size, "Check both export sizes.")
  requireCheck(a.dev !== b.dev || a.ino !== b.ino, "Supply two independent exports.")
  const bytes = readFileSync(first)
  requireCheck(bytes.equals(readFileSync(second)), "The two exports differ.")
  return bytes
}

export function checkOutputs(product, checkout, revision, first, second, baseline) {
  requireCheck(
    Object.hasOwn(releases, product) && /^[0-9a-f]{40}$/.test(revision),
    "Select a product and full commit ID."
  )
  const [owner] = releases[product]
  const repo = owner + "/" + product + "-factory"
  const read = (...args) => git(checkout, ...args)
  const origin = read("config", "--get", "remote.origin.url")
    .toString()
    .trim()
    .replace(/\.git$/, "")
  requireCheck(["https://github.com/" + repo, "git@github.com:" + repo].includes(origin), "Unexpected origin.")
  requireCheck(
    read("rev-parse", "refs/remotes/origin/main").toString().trim() === revision,
    "Review the fetched main tip."
  )
  const blob = (path) => read("cat-file", "blob", revision + ":" + path)
  const manifest = blob("records/manifest.json")
  requireCheck(digest(manifest) === blob("records.sha256").toString().trim(), "Record manifest checksum mismatch.")
  let catalog
  try {
    catalog = JSON.parse(manifest)
  } catch {
    throw new Error("Invalid record manifest.")
  }
  requireCheck(catalog?.format === "smithers-product-factory-seed/v1", "Unsupported record manifest.")
  const bytes = exportsFor(first, second)
  const candidate = load(bytes, product)
  const previous = load(baseline, product)
  let compared = 0
  const different = []
  for (const [i, variant] of candidate.variants.entries()) {
    for (const [j, step] of variant.steps.entries()) {
      const record = catalog.entries?.[step.key]
      const output = record?.outputs?.[0]
      requireCheck(
        record?.stepKey === step.key &&
          record.stepId === step.id &&
          record.outputs?.length === 1 &&
          output?.path === step.path &&
          output.sha256 === step.sha256,
        "Step differs from the pinned manifest."
      )
      const raw = blob("records/blobs/" + step.sha256)
      requireCheck(raw.equals(Buffer.from(step.text, "utf8")), "Output differs from its committed blob.")
      const old = previous.variants[i].steps[j]
      if (old.id !== step.id || old.path !== step.path || old.sha256 !== step.sha256) {
        different.push(variant.profile + "/" + old.id)
      }
      compared++
    }
  }
  requireCheck(!different.length, "Review changed outputs separately. " + different.join(", "))
  requireCheck(bytes.equals(baseline), "Review recording metadata or formatting changes separately.")
  return { compared, recordingSha256: digest(bytes), manifestSha256: digest(manifest) }
}

function candidateReport(product, checkout, revision, first, second) {
  requireCheck(Object.hasOwn(releases, product), "Select smithers or tevm.")
  const [owner] = releases[product]
  const baseline = git(import.meta.dirname, "rev-parse", "HEAD")
    .toString()
    .trim()
  const path = "apps/factory-site/recordings/" + product
  const old = (suffix) => git(import.meta.dirname, "cat-file", "blob", baseline + ":" + path + suffix)
  const published = old(".json")
  const previous = JSON.parse(old("-tree.json")).revision
  const checks = checkOutputs(product, checkout, revision, first, second, published)
  git(checkout, "merge-base", "--is-ancestor", previous, revision)
  requireCheck(
    git(checkout, "cat-file", "blob", revision + ":LICENSE").equals(old("-LICENSE.txt")),
    "Review changed license."
  )
  const changedPaths = git(
    checkout,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--name-only",
    "-z",
    previous,
    revision,
    "--"
  )
    .toString()
    .split("\0")
    .filter(Boolean).length
  const proof = "https://github.com/smithersai/smithers/blob/" + baseline + "/" + path
  const remote = "https://github.com/" + owner + "/" + product + "-factory"
  return {
    schema: "smithers/refresh-review/1",
    product,
    previous,
    revision,
    verifiedAt: new Date().toISOString(),
    changedPaths,
    ...checks,
    compare: remote + "/compare/" + previous + "..." + revision,
    previousProof: { recording: proof + ".json", tree: proof + "-tree.json", license: proof + "-LICENSE.txt" },
    decision: "ready for maintainer review"
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2)
    requireCheck(
      args.length === 6,
      "Usage: node refresh.mjs PRODUCT CHECKOUT REVIEWED_SHA FIRST_EXPORT SECOND_EXPORT NEW_REPORT"
    )
    const report = candidateReport(...args.slice(0, 5))
    writeFileSync(args[5], JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" })
    console.log(report.product, report.compared, "outputs match.", report.decision)
  } catch (error) {
    console.error(error.code ? "Check input files and supply a new report path." : error.message)
    process.exitCode = 1
  }
}
