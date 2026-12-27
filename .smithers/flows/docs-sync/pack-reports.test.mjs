import assert from "node:assert/strict"
import { test } from "node:test"
import { matchPackReports, needsInstalledTree } from "./pack-reports.mjs"

const packages = [{ dir: "packages/a", name: "@test/a" }, { dir: "packages/b", name: "@test/b" }]
const [a, b] = packages.map(({ name }) => ({ name, files: [{ path: "README.md" }] }))

test("each directory gets its own report from either npm format in any order", () => {
  for (const output of [[b, a], { [b.name]: b, [a.name]: a }]) {
    const reports = matchPackReports(packages, output)
    assert.equal(reports[0], a)
    assert.equal(reports[1], b)
  }
})

test("a wrong, missing, duplicate or extra report cannot certify a batch", () => {
  const extra = { name: "@test/extra", files: [] }
  assert.throws(() => matchPackReports(packages, [a]), /packages\/b: missing tarball/)
  assert.throws(() => matchPackReports(packages, [a, extra]), /missing tarball for @test\/b/)
  assert.throws(() => matchPackReports(packages, [a, a]), /duplicate tarball/)
  assert.throws(() => matchPackReports(packages, [a, b, extra]), /unexpected tarballs: @test\/extra/)
  assert.throws(() => matchPackReports([packages[0], packages[0]], [a]), /missing tarball/)
})

test("either spelling of bundled dependencies keeps the installed tree", () => {
  const plain = { manifest: { dependencies: { other: "*" } } }
  assert.equal(needsInstalledTree([plain]), false)
  for (const field of ["bundleDependencies", "bundledDependencies"]) {
    for (const value of [true, ["other"]]) {
      assert.equal(needsInstalledTree([plain, { manifest: { [field]: value } }]), true)
    }
  }
})
