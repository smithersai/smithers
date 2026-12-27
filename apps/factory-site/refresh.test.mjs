import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { releases } from "./explorer.mjs"
import { checkOutputs } from "./refresh.mjs"

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
const read = (file) => readFileSync(join(import.meta.dirname, file))

for (const [product, [owner, revision]] of Object.entries(releases)) {
  test(product + " review matches the public artifact and retains immutable proof references", () => {
    const report = JSON.parse(read("refresh-" + product + ".json"))
    assert.equal(report.product, product)
    assert.equal(report.revision, revision)
    assert.equal(report.recordingSha256, digest(read("recordings/" + product + ".json")))
    assert.equal(report.compared, 26)
    assert.equal(new Date(report.verifiedAt).toISOString(), report.verifiedAt)
    assert.equal(
      report.compare,
      "https://github.com/" + owner + "/" + product + "-factory/compare/" + report.previous + "..." + revision
    )
    for (const link of Object.values(report.previousProof)) {
      assert.match(
        link,
        /^https:\/\/github\.com\/smithersai\/smithers\/blob\/[a-f0-9]{40}\/apps\/factory-site\/recordings\//
      )
    }
  })

  test(product + " validates committed bytes only and refuses stale pins, aliasing and altered exports", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "factory-review-"))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.com", ...args], {
        cwd: dir,
        env,
        encoding: "utf8"
      }).trim()
    const bytes = read("recordings/" + product + ".json")
    const candidate = JSON.parse(bytes)
    const entries = {}
    const write = (path, data) => writeFileSync(join(dir, path), data)
    mkdirSync(join(dir, "records/blobs"), { recursive: true })
    for (const { steps } of candidate.variants) {
      for (const { key, id, path, sha256, text } of steps) {
        entries[key] = { stepKey: key, stepId: id, outputs: [{ path, sha256 }] }
        write("records/blobs/" + sha256, text)
      }
    }
    const manifest = JSON.stringify({ format: "smithers-product-factory-seed/v1", entries })
    write("records/manifest.json", manifest)
    write("records.sha256", digest(manifest))
    git("init", "-q", "-b", "main")
    git("remote", "add", "origin", "https://github.com/" + owner + "/" + product + "-factory.git")
    git("add", "records", "records.sha256")
    git("commit", "-qm", "Seed")
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    const pin = git("rev-parse", "HEAD")
    const first = join(dir, "one.json")
    const second = join(dir, "two.json")
    writeFileSync(first, bytes)
    writeFileSync(second, bytes)
    const check = (rev = pin, other = second) => checkOutputs(product, dir, rev, first, other, bytes)
    const blob = "records/blobs/" + candidate.variants[0].steps[0].sha256
    write(blob, "pending changes")
    assert.equal(check().compared, 26)
    assert.throws(() => check("f".repeat(40)), /fetched main/)
    assert.throws(() => check(pin, first), /independent/)
    writeFileSync(second, Buffer.alloc(bytes.length))
    assert.throws(() => check(), /exports differ/)
    const altered = Buffer.from(JSON.stringify({ ...candidate, extra: "unreviewed" }))
    writeFileSync(first, altered)
    writeFileSync(second, altered)
    assert.throws(() => check(), /metadata/)
    writeFileSync(first, bytes)
    writeFileSync(second, bytes)
    git("commit", "-am", "Corrupt blob")
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    assert.throws(() => check(git("rev-parse", "HEAD")), /committed blob/)
    write("records.sha256", "broken")
    git("commit", "-am", "Corrupt manifest checksum")
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    assert.throws(() => check(git("rev-parse", "HEAD")), /checksum/)
    git("remote", "set-url", "origin", "https://example.org/factory")
    assert.throws(() => check(), /origin/)
  })
}
