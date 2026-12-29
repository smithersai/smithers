import * as Target from "@smthrs/targets/Target"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readdir } from "node:fs/promises"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { workspacePackages } from "../../../packages/repo-targets/scripts/workspace-packages.mjs"
import { Package } from "../PACKAGE.ts"
import { bundleArgs, bunNativeTests, nativeTests, sourceArgs } from "./coding-native-gate.mjs"

test("coding gates track source-only groups at every Smithers package boundary", () => {
  const metadata = Target.metadata(Package.codingPolicy)
  const groups = metadata.dependencies.map(Target.metadata).filter((member) => member.target === "Filegroup")
  const backend = groups.filter((member) => (member.attrs as { cwd: string }).cwd.startsWith("packages/smithers"))
  const actual = backend.map((member) => (member.attrs as { cwd: string }).cwd).sort()
  // The eval suites nested beside the packages they measure are not sources
  // the flows import (#4090).
  const evalSuites = new Set([
    "packages/smithers/agent/regression",
    "packages/smithers/agent/harness/benchmarks/swebench"
  ])
  const expected = workspacePackages().map((member) => member.dir)
    .filter((dir) => dir === "packages/smithers" || dir.startsWith("packages/smithers/"))
    .filter((dir) => !evalSuites.has(dir)).sort()
  assert.deepEqual(actual, expected)
  for (const group of backend) {
    assert.equal(group.dependencies.length, 0, "source groups must not trigger package builds")
    assert.deepEqual(group.inputs, [
      { _tag: "Glob", pattern: "src/**", exclude: [] },
      { _tag: "File", path: "package.json" },
      { _tag: "File", path: "tsconfig.json" }
    ])
  }
  assert.ok(metadata.inputs.some((input) => input._tag === "PnpmWorkspace" && input.path === "//pnpm-workspace.yaml"))
})

// A rebased stack replays these verdicts, so their declarations must name what
// the fixtures read: `coding-host.test.ts` loads the project configuration.
test("the fast coding checks replay unchanged verdicts over their declared inputs", () => {
  for (const target of [Package.codingPolicy, Package.codingRuntime]) {
    const metadata = Target.metadata(target)
    assert.equal(metadata.cacheable, true)
    assert.ok(
      metadata.inputs.some((input) => input._tag === "File" && input.path === "//.smithers/coding-project.json")
    )
    assert.ok(metadata.inputs.some((input) => input._tag === "File" && input.path === "//pnpm-lock.yaml"))
  }
})

// Every fixture under .smithers/flows/test, not just the coding family. Forty-five of the
// eighty-seven were in no target and in no gate when this claim was widened:
// they ran only under this package's bare `pnpm test`, which no workflow
// invokes, so nothing they asserted could report a regression. Ownership is
// read from the declarations, never from PACKAGE.ts source text, so a target
// that builds its file list stays visible here.
test("every flows fixture belongs to a declared gate; native targets stay separate and uncached", async () => {
  const actual = (await readdir(fileURLToPath(new URL("./", import.meta.url)))).filter((name) =>
    /\.test\.(?:ts|mjs)$/.test(name)
  )
  const ordinary = Object.values(Package).filter((target) => Target.metadata(target).target === "NodeTest")
    .flatMap((target) =>
      (Target.metadata(target).attrs as { runner: { tests?: ReadonlyArray<{ path: string }> } }).runner.tests ?? []
    )
    .map((file) => file.path.split("/").at(-1)!).filter((name) => actual.includes(name))
  // Fixtures a second runtime re-runs. The native gate owns its fixtures alone.
  const twice = ordinary.filter((name, index) => ordinary.indexOf(name) !== index).sort()
  assert.deepEqual([...new Set(twice)], [
    "coding-check-detection.test.ts",
    "coding-host-modules.test.ts",
    "coding-host-policy.test.ts",
    "coding-landing-config.test.ts",
    "coding-landing.test.ts",
    "coding-project-config.test.ts",
    "coding-source-publication.test.ts",
    "coding-vibe-admission.test.ts",
    "coding-vibe-evidence.test.ts",
    "coding-vibe-landing.test.ts",
    "coding-wiki-registry.test.ts"
  ], "a fixture in two ordinary targets is a declared runtime pair")
  assert.deepEqual(
    [...new Set(ordinary)].filter((name) => nativeTests.includes(name)).sort(),
    [],
    "dual ownership is declared, not accidental"
  )
  assert.deepEqual([...new Set([...ordinary, ...nativeTests])].sort(), actual.sort())
  for (const target of [Package.codingNative, Package.codingNativeBun, Package.codingBundle, Package.codingBundleBun]) {
    const metadata = Target.metadata(target)
    const attrs = metadata.attrs as { timeout: string; args: string[]; tools: unknown[] }
    assert.equal(metadata.target, "Shell.Test")
    // The JJ and exporter bytes the gate spawns are key material, not host luck.
    assert.deepEqual(attrs.tools, [
      { _tag: "HostBin", name: "jj" },
      { _tag: "HostBin", name: "smithers-jj-export", env: "SMITHERS_WORKSPACE_JJ_EXPORT_BINARY" }
    ])
    assert.equal(metadata.cacheable, false)
    assert.equal(attrs.timeout, "45m")
    assert.equal(attrs.args[0], ".smithers/flows/test/coding-native-gate.mjs")
  }
  assert.ok(!bunNativeTests.includes("wiki-citation-uncertainty.test.ts"))
  assert.ok(bunNativeTests.includes("coding-native.test.ts"))
  assert.ok(ordinary.includes("moved-off-agent-dispatch-driver.test.ts"))
  for (const tests of [nativeTests, bunNativeTests]) assert.ok(tests.includes("moved-off-agent-dispatch.test.ts"))
})

test("every native source fixture names a real path under the hidden flows directory", () => {
  for (const fixture of bunNativeTests) {
    assert.deepEqual(sourceArgs(fixture, true), ["test", `./.smithers/flows/test/${fixture}`])
  }
  for (const fixture of nativeTests) {
    assert.deepEqual(sourceArgs(fixture, false), [
      "--import",
      "vibelang/register",
      "--experimental-strip-types",
      "--test",
      "--test-concurrency=1",
      `./.smithers/flows/test/${fixture}`
    ])
  }
})

test("the bundle acceptance child can load the deployment builder under each runtime", () => {
  const entry = ".smithers/flows/test/coding-host-bundle.mjs"
  for (const mode of ["plan", "request"]) {
    assert.deepEqual(bundleArgs(mode, false), ["--import", "vibelang/register", entry, mode])
    assert.deepEqual(bundleArgs(mode, true), [entry, mode])
  }
})

test("Node-hosted security checks belong to the required native gate, never a cached ordinary runner", () => {
  const fixture = "coding-hosted-tools.test.ts"
  assert.ok(nativeTests.includes(fixture), "Node must run the assembled hosted security checks")
  assert.ok(!bunNativeTests.includes(fixture), "the Node host fixture needs Node's synchronous module hooks")
  const native = Target.metadata(Package.codingNative)
  assert.equal(native.target, "Shell.Test")
  assert.equal(native.cacheable, false)
  const nativeAttrs = native.attrs as { args: string[]; tools: unknown[] }
  assert.deepEqual(nativeAttrs.args.slice(0, 2), [".smithers/flows/test/coding-native-gate.mjs", "source"])
  assert.deepEqual(nativeAttrs.tools, [
    { _tag: "HostBin", name: "jj" },
    { _tag: "HostBin", name: "smithers-jj-export", env: "SMITHERS_WORKSPACE_JJ_EXPORT_BINARY" }
  ])
  for (const target of Object.values(Package)) {
    const metadata = Target.metadata(target)
    if (metadata.target !== "NodeTest") continue
    const attrs = metadata.attrs as { runner: { tests?: ReadonlyArray<{ path: string }> } }
    assert.ok(!attrs.runner.tests?.some((file) => file.path.endsWith(`/${fixture}`)))
  }
  const missing = spawnSync(process.execPath, [
    fileURLToPath(new URL("./coding-native-gate.mjs", import.meta.url)),
    "source",
    fixture
  ], {
    encoding: "utf8",
    timeout: 15_000,
    env: { PATH: process.env.PATH, SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: "/smithers-acceptance-does-not-exist/helper" }
  })
  assert.equal(missing.status, 1, missing.stderr)
  assert.match(missing.stderr, /Native coding prerequisite is missing/)
  assert.doesNotMatch(missing.stdout, /Native coding gate:/)
})

test("the hosted security fixture itself refuses a missing helper instead of skipping its composed checks", () => {
  const result = spawnSync(process.execPath, [
    "--import",
    "vibelang/register",
    "--test",
    fileURLToPath(new URL("./coding-hosted-tools.test.ts", import.meta.url))
  ], {
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: process.env.PATH, SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: "/smithers-acceptance-does-not-exist/helper" }
  })
  assert.equal(result.error, undefined)
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stdout + result.stderr, /smithers-jj-export|SMITHERS_WORKSPACE_JJ_EXPORT_BINARY/)
  assert.doesNotMatch(result.stdout, /# SKIP/)
})

test("native gate refuses absent prerequisites before an opt-in fixture can skip", () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./coding-native-gate.mjs", import.meta.url))], {
    encoding: "utf8",
    timeout: 15_000,
    env: { PATH: process.env.PATH, SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: "/smithers-acceptance-does-not-exist/helper" }
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /Native coding prerequisite is missing/)
  assert.doesNotMatch(result.stdout, /Native coding gate:/)
  // Unset, the helper is found on PATH, as the build resolves it; none is absent.
  const unset = spawnSync(process.execPath, [fileURLToPath(new URL("./coding-native-gate.mjs", import.meta.url))], {
    encoding: "utf8",
    timeout: 15_000,
    env: { PATH: "/smithers-acceptance-does-not-exist" }
  })
  assert.equal(unset.status, 1, unset.stderr)
  assert.match(unset.stderr, /Native coding prerequisite is missing/)
  const unlisted = spawnSync(process.execPath, [
    fileURLToPath(new URL("./coding-native-gate.mjs", import.meta.url)),
    "source",
    "../unlisted.ts"
  ], {
    encoding: "utf8",
    timeout: 15_000,
    env: { PATH: process.env.PATH }
  })
  assert.equal(unlisted.status, 1, unlisted.stderr)
  assert.match(unlisted.stderr, /Select an existing source fixture/)
})
