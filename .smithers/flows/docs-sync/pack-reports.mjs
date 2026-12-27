import assert from "node:assert/strict"

// npm 12 keys the JSON by package name. Earlier versions return an array.
// Associate files by the reported name, independent of argument or key order.
export function matchPackReports(packages, output) {
  const reports = new Map()
  for (const report of Object.values(output)) {
    assert.ok(!reports.has(report.name), `duplicate tarball for ${report.name}`)
    reports.set(report.name, report)
  }
  const ordered = packages.map(({ dir, name }) => {
    const report = reports.get(name)
    assert.ok(report, `${dir}: missing tarball for ${name}`)
    reports.delete(name)
    return report
  })
  assert.equal(reports.size, 0, `unexpected tarballs: ${[...reports.keys()].join(", ")}`)
  return ordered
}

// npm walks each installed dependency tree even when it ships none of it.
// Keep the original tree whenever a manifest asks npm to bundle dependencies.
export function needsInstalledTree(packages) {
  return packages.some(({ manifest }) => manifest.bundleDependencies || manifest.bundledDependencies)
}
