/**
 * The site's declarations cover what its suites, scripts and pages read.
 *
 * Targets are not confined to their inputs, so an undeclared read succeeds
 * and a cached verdict outlives the file it judged. These tests compare each
 * declaration with the files its code names, and plan the build's inputs
 * without running Astro.
 */
import assert from "node:assert/strict"
import { globSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, posix, relative } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { installEffectResolution } from "../../../packages/smithers/build/build-cli/src/effect-resolution.js"

installEffectResolution()
const { Smithers: S } = await import("@smthrs/targets")
const { isFilegroup } = await import("@smthrs/targets/Filegroup")
const { expandGlob, resolvePath } = await import("@smthrs/targets/Input")
const { metadata } = await import("@smthrs/targets/Target")
const { Package } = await import("../PACKAGE.ts")
const { PackageIndex } = await import("../../../packages/smithers/build/build-cli/src/PackageIndex.ts")
const { plan } = await import("../../../packages/smithers/build/build-cli/src/internal/PackagePlanner.ts")

const root = fileURLToPath(new URL("../../..", import.meta.url))
const site = "apps/site"
const read = (path) => readFileSync(join(root, path), "utf8")
/** What the build wrote to dist is not a source: a target reaches it through an edge on `build`. */
const isFile = (path) =>
  !path.startsWith(`${site}/dist/`) && statSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true

/** A path opened with `new URL(…, import.meta.url)`, or a relative one in an import or a stylesheet. */
const named = /new URL\(["']([^"':?#\s$]+)["'],\s*import\.meta\.url\)|["'(](\.{1,2}\/[^"'()?#\s$]+)/g

/** Adds a file and every repository file its code names to `found`. A page or source opened as text is only read. */
const reads = (path, found = new Set(), text = false) => {
  if (found.has(path) || !isFile(path)) return found
  found.add(path)
  if (text || !/\.(?:astro|css|m?js|tsx?)$/.test(path)) return found
  for (const [, opened, loaded] of read(path).matchAll(named)) {
    reads(posix.join(posix.dirname(path), opened ?? loaded), found, opened !== undefined)
  }
  return found
}

const expanded = new Map()
/** The files a target's key covers: its declared inputs and those of every target it depends on. */
const covered = (target) => {
  if (!expanded.has(target)) expanded.set(target, expand(target))
  return expanded.get(target)
}
const expand = async (target) => {
  const { attrs, dependencies, inputs, sourceFile } = metadata(target)
  const home = isFilegroup(target) && attrs.cwd !== "." ? attrs.cwd : relative(root, dirname(sourceFile))
  const files = new Set()
  for (const input of inputs) {
    if (input._tag === "File") files.add(resolvePath(home, input.path))
    if (input._tag === "Glob") for (const path of await expandGlob(root, home, input)) files.add(path)
  }
  for (const dependency of dependencies) for (const path of await covered(dependency)) files.add(path)
  return files
}

/** The suites and scripts a target runs. */
const entries = ({ runner, script, shell }) => [
  ...(runner?.tests ?? []).map(({ path }) => resolvePath(site, path)),
  ...(script === undefined ? [] : [resolvePath(site, script.path)]),
  ...(shell?.match(/apps\/site\/\S+\.mjs/g) ?? []).flatMap((path) => globSync(path, { cwd: root }))
]
const targets = Object.entries(Package).map(([name, target]) => ({ name, target, runs: entries(metadata(target).attrs) }))

test("every site suite runs in a target or a named workflow", () => {
  const workflows = {
    "docs-branding": "design",
    "public-install": "public-install",
    "quickstart-accuracy": "public-install"
  }
  const run = new Set(targets.flatMap(({ runs }) => runs))
  for (const suite of globSync(`${site}/scripts/**/*.test.mjs`, { cwd: root })) {
    const workflow = workflows[posix.basename(suite, ".test.mjs")]
    if (workflow === undefined) assert.ok(run.has(suite), `${suite}: add it to a target in ${site}/PACKAGE.ts`)
    else assert.ok(read(`.github/workflows/${workflow}.yml`).includes(suite), `${workflow}.yml must run ${suite}`)
  }
})

test("every target declares the files its suites, scripts and pages name", async () => {
  const undeclared = []
  const compare = async (name, target, paths) => {
    const declared = await covered(target)
    for (const path of paths) if (!declared.has(path)) undeclared.push(`${name}: ${path}`)
  }
  for (const { name, runs, target } of targets) await compare(name, target, runs.flatMap((path) => [...reads(path)]))
  const { build } = JSON.parse(read(`${site}/package.json`)).scripts
  const built = build.match(/scripts\/\S+\.mjs/g).map((path) => `${site}/${path}`)
  await compare("build", Package.build, [...built, ...pages()].flatMap((path) => [...reads(path)]))
  assert.deepEqual([...new Set(undeclared)].sort(), [])
})

/** What Astro starts from. */
const pages = () => [`${site}/astro.config.mjs`, ...globSync(`${site}/src/**/*.{astro,css,js,ts,tsx}`, { cwd: root })]

test("the site build key tracks stylesheets, fonts and screenshots", async () => {
  const root = mkdtempSync(join(tmpdir(), "smithers-site-inputs-"))
  const put = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  try {
    for (const path of [
      "package.json", "yarn.lock", "CHANGELOG.md", "apps/site/PACKAGE.ts",
      "apps/site/astro.config.mjs", "apps/site/package.json", "apps/site/tsconfig.json"
    ]) put(path, path.endsWith(".json") ? "{}" : "")
    const screenshot = "apps/site/docs/app/images/settings.light.webp"
    const shared = pages().flatMap((path) => [...reads(path)]).filter((path) => !path.startsWith(`${site}/`))
    assert.ok(shared.some((path) => path.endsWith(".woff2")), "the shared stylesheets name the fonts")
    const assets = [
      "apps/site/src/styles/starlight.css",
      "apps/site/src/styles/navigation.css",
      "apps/site/src/styles/site.css",
      ...new Set(shared),
      screenshot
    ]
    for (const path of assets) put(path, "before")
    // Use the build declaration itself, so a dropped input breaks this test.
    // A filegroup isolates input planning from tool discovery and execution.
    const inputs = S.Filegroup({ cwd: "apps/site", srcs: metadata(Package.build).inputs })
    const packageJson = S.file("//package.json")
    const index = PackageIndex.make({
      root,
      workspace: S.Workspace("site-inputs", {
        repository: "git+https://example.invalid/site-inputs.git",
        cache: S.Cache({ directory: ".flows" }),
        runtime: S.Runtime.Node({ version: ">=26.4.0" }),
        packageManager: S.PackageManager.Yarn({ manifest: packageJson, lockfile: S.file("//yarn.lock") }),
        nodeModules: S.Npm.NodeModules({ packageJson })
      }),
      factory: undefined,
      packages: [{ file: "apps/site/PACKAGE.ts", packagePath: "apps/site", value: S.Package({ targets: { inputs } }) }]
    })
    const inspect = async () => (await plan({
      index, cacheDirectory: ".flows", verb: "auto", patterns: ["//apps/site:inputs"]
    })).nodes.get("//apps/site:inputs")
    const first = await inspect()
    const paths = first.declaredInputs.flatMap((input) => input.files.map((file) => file.path))
    for (const path of assets) {
      assert.ok(paths.includes(path), `${path} must be a declared build input`)
      put(path, "after!")
      assert.notEqual((await inspect()).keyPreview, first.keyPreview, `editing ${path} must invalidate the build inputs`)
      put(path, "before")
      assert.equal((await inspect()).keyPreview, first.keyPreview, `restoring ${path} must restore the original key`)
    }
    const added = "apps/site/docs/app/images/settings.dark.webp"
    put(added, "dark")
    assert.notEqual((await inspect()).keyPreview, first.keyPreview, "adding a screenshot must invalidate the build inputs")
    rmSync(join(root, added))
    assert.equal((await inspect()).keyPreview, first.keyPreview)
    rmSync(join(root, screenshot))
    assert.notEqual((await inspect()).keyPreview, first.keyPreview, "removing a screenshot must invalidate the build inputs")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
