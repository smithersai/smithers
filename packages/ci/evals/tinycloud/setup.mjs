// Rehearse the reviewed migration in a disposable checkout of the pinned public SDK.
// All project-specific policy stays here. setup --bun supplies the workspace and action.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs"
import { fileURLToPath } from "node:url"

const { revisions } = JSON.parse(readFileSync(new URL("revisions.json", import.meta.url), "utf8"))
// A source checkout pins packages npm may not have yet. Name an installed smithers-ci to rehearse the published one.
const cli = process.env.SMITHERS_CI_CLI ?? fileURLToPath(new URL("../../bin/smithers-ci.mjs", import.meta.url))
const run = (bin, ...args) => execFileSync(bin, args, { encoding: "utf8" }).trim()
const read = path => readFileSync(path, "utf8")
const write = (path, value) => writeFileSync(path, value)
const edit = (path, from, to) => {
  const text = read(path)
  const next = text.replace(from, to)
  assert.notEqual(next, text, "Missing edit in " + path)
  write(path, next)
}
const setup = (...flags) => run(process.execPath, cli, "setup", "--bun", "--workflow=workspace.yml", "--workflow=web-sdk-tests.yml", ...flags)
assert.ok(Object.hasOwn(revisions, run("git", "rev-parse", "HEAD")), "Check out a revision in revisions.json")
assert.equal(run("bun", "--version"), "1.4.5")
if (!existsSync("turbo.json")) {
  console.log(setup("--check"))
  process.exit(0)
}
assert.equal(run("git", "status", "--porcelain", "--ignored"), "", "Use a pristine disposable checkout")
const root = JSON.parse(read("package.json"))
assert.equal(root.devDependencies.turbo, "^2.11.9")
delete root.devDependencies.turbo
root.packageManager = "bun@1.4.5"
const scripts = root.scripts
for (const name of ["build", "dev", "test", "lint"]) {
  assert.equal(scripts[name], "turbo " + name)
  delete scripts[name]
}
Object.assign(scripts, {
  "check:workspace": "bun run all build //.smithers:build //.smithers:lint",
  "build:release": "bun run build --no-cache",
  "build:web": "bun run all build //.smithers:build_packages_web-sdk",
  "test:web": "bun run all test '//.smithers/web:*' --jobs 4",
  "test:affected": "bun run all affected test '//.smithers/web:*' --jobs 4",
  doc: "bun run all build //.smithers:doc",
  "dev:apps": "bun run all build //.smithers:dev_apps_web-sdk-example",
  "demo:build": "bun run all build //.smithers:build_apps_web-sdk-example",
  "openkey-demo:build": "bun run all build //.smithers:build_apps_openkey-example",
  "node-demo": "bun run all build //.smithers:build_packages_node-sdk && bun run --cwd apps/node-demo src/demo.ts",
  "docs:generate-api": "bun run all build //.smithers:doc_documenter"
})
assert.ok(!JSON.stringify(root).includes("turbo"))
write("package.json", JSON.stringify(root, null, 2) + "\n")
unlinkSync("turbo.json")
edit(".gitignore", ".turbo\n", "/.flows/\n")
edit("bun.lock", /^        "turbo": "\^2.11.9",\n|^    "(?:@turbo\/[^"]+|turbo)": \[.*\],\n\n/gm, "")
console.log(setup())
mkdirSync(".smithers/web")
write(".smithers/web/PACKAGE.ts", read(new URL("Web.ts.txt", import.meta.url)))
const outputs = {}
for (const member of root.workspaces.filter(name => !name.includes("*"))) {
  outputs[member] = member === "packages/sdk-rs" ? ["web-sdk-wasm", "node-sdk-wasm"] : ["dist"]
}
outputs["tests/sdk-services"] = ["dist"]
outputs["apps/openkey-example"] = ["build"]
write(".smithers/build.json", JSON.stringify({
  // The SDK's Turbo configuration reuses lint too, without the root ESLint configuration it reads.
  inputs: ["tsconfig.base.json", "bunfig.toml", "Cargo.*", "scripts/**/*", ".eslintrc"],
  reusable: ["lint"],
  outputs
}, null, 2) + "\n")
run("bun", "install", "--cwd", ".smithers", "--ignore-scripts")
const workflows = ".github/workflows/"
const workspace = workflows + "workspace.yml"
const web = workflows + "web-sdk-tests.yml"
const release = workflows + "changesets.yml"
const courier = workflows + "courier-stable-stage.yml"
edit(workspace, "      - uses: actions/setup-node@v4\n        with:\n          node-version: 20.19.4\n\n", "")
edit(workspace, "      - name: Smoke the built CLI", "      - uses: actions/setup-node@v4\n        with:\n          node-version: 20.19.4\n      - name: Smoke the built CLI")
edit(workspace, /turbo's envMode is "loose"/, "Smithers passes NODE_OPTIONS through")
edit(workspace, /turbo (build|lint)/g, "bun run $1")
// Selecting both roots in one invocation shares build nodes even on a cold worker.
edit(workspace, "Build every workspace package", "Build and lint every workspace package")
edit(workspace, /        run: bun run build\n\n      - name: Lint every workspace package[\s\S]*?        run: bun run lint\n/,
  "        run: bun run check:workspace\n")
edit(web, "turbo.json|", ".smithers/*|.github/actions/setup-smithers/*|.github/scripts/run-private-tests.sh|")
edit(web, "bunx turbo build --filter=@tinycloud/web-sdk...", "bun run build:web")
edit(web, /      - name: Run each web-sdk test file[\s\S]*?(?=      - name: Install Playwright Chromium)/,
  "      - name: Run each web-sdk test file with Smithers\n        if: steps.gate.outputs.run == 'true'\n        run: bun run test:web --no-cache\n\n")
// These sealed release commits carry their own package.json, build script and frozen lock.
edit(courier, 'bunx turbo build "${filters[@]}"', 'bun run build "${filters[@]}"')
// Since December 27 the release checks the Bun it downloads. The version, the archive and the checksum move together:
// a new version beside the old archive would still run the old Bun.
const pinned = read(release).includes("bun-download-url")
edit(release, /bun-version: '1.3.14'/g, "bun-version: '1.4.5'")
if (pinned) {
  edit(release, /bun-v1\.3\.14\/bun-linux-x64\.zip/g, "bun-v1.4.5/bun-linux-x64.zip")
  edit(release, /9fd36f87e4b90b07632b987a2e4ec81ca15a62c81bf983190cea6d715be2ad74/g,
    "f05d28a3862f4b84395c7fa32480b835dd47482e80b7e7a49a115227f0c06083")
  edit(release, "from the pinned 1.3.14 archive", "from the pinned 1.4.5 archive")
}
// The first build is of this source. Recovery builds an earlier release commit, which may predate `.smithers`.
const install = "bun install --cwd .smithers --frozen-lockfile --ignore-scripts"
edit(release, /^( +)bun run build:release$/m, `$1${install}\n$1bun run build:release`)
const recovery = `if [ -f .smithers/bun.lock ]; then ${install}; fi`
if (pinned) edit(release, /(          fi\n)( +)bun run build:release$/m, `$1$2${recovery}\n$2bun run build:release`)
else edit(release, "        run: bun run build:release", `        run: |\n          ${recovery}\n          bun run build:release`)
edit("packages/web-sdk/scripts/replica-size-policy.ts", 'path === "turbo.json"', 'path.startsWith(".smithers/")')
edit("agent.dev.md", "through turbo", "through the release commit’s build script")
console.log(setup("--check"))
