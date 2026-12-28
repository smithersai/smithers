import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { manifest } from "../../../packages/smithers/scripts/lock-terminal.mjs"
import { installedPin, projections, publishedPin } from "./public-install.mjs"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const registry = (latest, next, respond = pkg => Response.json(pkg)) => async (url, options) => {
  assert.equal(new URL(url).origin, "https://registry.npmjs.org")
  assert.equal(options.redirect, "error")
  const [name, tag] = new URL(url).pathname.slice(1).split("/").map(decodeURIComponent)
  const version = tag === "next" ? next : tag === "latest" ? latest : tag
  return respond({
    name, version,
    bin: name === "smithers-ci" ? { "smithers-ci": "ci" } : { smthrs: "cli", smithers: "cli" },
    dependencies: { "@smthrs/cli": version },
    dist: { integrity: "sha512-" + name + "-" + version }
  }, tag)
}

test("prefer stable, allow a preview during bootstrap and reject downgrades", async () => {
  const preview = "1.0.0-rc.9"
  assert.equal(await publishedPin(preview, registry("0.0.0", "1.0.0-rc.10")), "1.0.0-rc.10")
  assert.equal(await publishedPin(preview, registry("1.0.0", "2.0.0-rc.1")), "1.0.0")
  await assert.rejects(publishedPin("1.0.0", registry("0.0.0", preview)), /rollback/)
  await assert.rejects(publishedPin("1.0.1", registry("1.0.0", preview)), /rollback/)
})

test("do not promote a stable build through next or an RC through latest", async () => {
  const preview = "1.0.0-rc.9"
  await assert.rejects(publishedPin(preview, registry("0.0.0", "1.0.0")), /channel/)
  await assert.rejects(publishedPin(preview, registry(preview)), /channel/)
  assert.throws(() => projections(root, "latest"))
})

test("read each tag once and cross-check every exact install before advancing", async () => {
  const calls = []
  const get = registry("1.0.0", undefined, (pkg, tag) => {
    calls.push(pkg.name + "@" + tag)
    return Response.json(pkg)
  })
  assert.equal(await publishedPin("1.0.0-rc.9", get), "1.0.0")
  assert.deepEqual(calls.sort(), ["smithers-ci", "@smthrs/cli", "smthrs"].flatMap(
    name => [name + "@latest", name + "@1.0.0"]
  ).sort())
})

test("partial, mismatched or malformed releases never update the pin", async () => {
  for (const target of ["smithers-ci", "@smthrs/cli", "smthrs"]) {
    const commands = target === "smithers-ci" ? ["smithers-ci"] : ["smthrs", "smithers"]
    for (const record of ["latest", "1.0.0"]) {
      const reject = async bad => {
        const get = registry("1.0.0", undefined, (pkg, tag) =>
          pkg.name === target && tag === record ? bad(pkg) : Response.json(pkg))
        await assert.rejects(publishedPin("1.0.0-rc.9", get), target + "@" + record)
      }
      await reject(pkg => Response.json(pkg, { status: 206 }))
      await reject(() => new Response(null, { status: 404 }))
      for (const patch of [
        { version: "2.0.0" }, { version: "latest" }, { name: "other" }, { bin: {} },
        { dist: {} }, { dist: { integrity: " " } }, { dist: { integrity: "sha512-other" } }
      ]) await reject(pkg => Response.json({ ...pkg, ...patch }))
      if (target !== "@smthrs/cli") await reject(pkg => Response.json({ ...pkg, dependencies: {} }))
      for (const command of commands) {
        for (const value of ["  ", [], true]) {
          await reject(pkg => Response.json({ ...pkg, bin: { ...pkg.bin, [command]: value } }))
        }
      }
    }
  }
})

test("the copied setup checks the temporary directory and the exact preview", t => {
  const path = "packages/ci/scripts/site/onboarding-prompt.md"
  const prompt = readFileSync(join(root, path), "utf8")
  const setup = prompt.split("```sh\n")[1].split("```")[0]
  const dir = mkdtempSync(join(tmpdir(), "preview-check-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, "home")
  const selected = join(dir, "home tools")
  const masked = join(home, "temp")
  const alias = join(dir, "alias")
  mkdirSync(selected)
  mkdirSync(masked, { recursive: true })
  symlinkSync(masked, alias, "dir")
  const version = installedPin()
  const run = (metadata, temp = selected) => spawnSync("sh", ["-c", `
    trap 'if [ -n "\${tool:-}" ]; then rm -f "$tool/release.json"; rmdir "$tool"; fi' EXIT
    npm() {
      [ "$*" = "view smithers-ci@${version} version engines.node bin.smithers-ci --json" ] || exit 2
      printf '%s\\n' "$METADATA"
    }
    ${setup}
  `], {
    cwd: dir, encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: temp ?? undefined, METADATA: JSON.stringify(metadata) }
  })
  const release = { version, "engines.node": ">=22.19.0", "bin.smithers-ci": "bin/smithers-ci.mjs" }
  for (const temp of [selected, null, ""]) {
    const ok = run(release, temp)
    assert.equal(ok.status, 0, ok.stderr)
    const tool = ok.stdout.match(/^tool=(.+)$/m)?.[1]
    assert.ok(tool)
    assert.equal(dirname(tool), realpathSync(temp || "/tmp"))
    assert.ok(ok.stdout.endsWith("\npreview=" + version + "\n"))
    assert.ok(ok.stdout.includes(release["engines.node"]))
  }
  for (const temp of [home, masked, alias]) {
    const rejected = run(release, temp)
    assert.equal(rejected.status, 1)
    assert.match(rejected.stderr, /TMPDIR outside/)
    assert.doesNotMatch(rejected.stdout, /tool=|preview=/)
  }
  for (const patch of [
    { version: "0.0.0" }, { version: undefined }, { "engines.node": "  " }, { "engines.node": undefined },
    { "bin.smithers-ci": undefined }, { "bin.smithers-ci": "other.js" }
  ]) {
    const rejected = run({ ...release, ...patch })
    assert.equal(rejected.status, 1, JSON.stringify(patch))
    assert.match(rejected.stderr, /version|engines\.node|executable/)
    assert.doesNotMatch(rejected.stdout, /preview=/)
  }
})

test("public install commands match and the next refresh preserves historical evidence", t => {
  const current = installedPin()
  const next = "99.1.0-rc.7"
  const dir = mkdtempSync(join(tmpdir(), "install-pin-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual([...projections(root, current).keys()], [])
  const runtime = projections(root, current, "99.9.9")
  for (const path of ["packages/ci/scripts/npm-readme.md", "packages/ci/docs/reference/cli.md",
    "apps/site/docs/app/pages/quickstart.md", "apps/site/public/llms-full.txt", "packages/ci/README.md"]) {
    assert.ok(runtime.get(path)?.includes("99.9.9"), path)
  }
  const llms = "apps/site/public/llms-full.txt"
  const floor = readFileSync(join(root, llms), "utf8").match(/Node [\d.]+\+ & jj/)?.[0]
  assert.ok(floor && runtime.get(llms).includes(floor))
  assert.throws(() => projections(root, current, "lts/*"))
  const changed = projections(root, next)
  for (const path of [
    "apps/site/src/data/project.json", "apps/site/public/docs/local-quickstart.md",
    "packages/ci/docs/README.md", "packages/ci/docs/getting-started/quickstart.md",
    "apps/site/public/llms-full.txt", "packages/ci/evals/customer-onboarding/prompt.ts", "README.md"
  ]) assert.ok(changed.get(path)?.includes(next), path)
  const agentPage = changed.get("apps/site/docs-redirect/src/agent/Page.ts")
  assert.ok(agentPage?.includes(`npx --yes smthrs@${next} tui`), "agent.smithers.sh must follow the public release")
  assert.ok(agentPage.includes(`npm i @smthrs/agent@${next} `))
  assert.ok(changed.get(llms).includes("`smthrs@0.35.0"), "a version quoted from history stays as written")
  const installer = "packages/smithers/scripts/install-terminal.sh"
  assert.ok(changed.get(installer)?.includes("@smthrs/cli@" + next), "the per-user installer must follow the public release")
  assert.ok(!changed.get(installer).includes("@smthrs/cli@" + current))
  assert.deepEqual(manifest(changed.get(installer)).dependencies, { "@smthrs/cli": next }, "a refresh locks the new release")
  // Manual commands and agent prompts follow the published pin. Each prompt
  // checks the launcher separately from the workflow runtime.
  function checkPreview(text, pin, copies, path) {
    if (path.endsWith("quickstart.md") || path.endsWith("README.md")) {
      assert.equal(text.split(`npm view smithers-ci@${pin} version engines.node --json`).length - 1, copies, path)
    } else {
      assert.equal(text.split(`spec=smithers-ci@${pin}`).length - 1, copies, path)
      assert.equal(text.split('npm view "$spec" version engines.node bin.smithers-ci --json').length - 1, copies, path)
    }
    assert.doesNotMatch(text, /smithers-ci@(?:next|latest)\b/, path)
    assert.equal(text.match(/\$cli" apply --check --json/g)?.length, copies, path)
    assert.ok(text.indexOf("--commits 1 --json") > text.indexOf("apply --check --json"), path)
    assert.equal(text.match(/--prefix "\$tool" "smithers-ci@\$preview"/g)?.length, copies, path)
  }
  for (const path of ["packages/ci/docs/README.md", "packages/ci/docs/getting-started/quickstart.md"]) {
    assert.equal(runtime.has(path), false, path)
    const updated = changed.get(path)
    assert.ok(updated.includes(`npx --yes smithers-ci@${next} inventory`), path)
    checkPreview(updated, next, 1, path)
  }
  for (const path of ["packages/ci/scripts/site/onboarding-prompt.md", "packages/ci/docs/splash/index.html"]) {
    const original = readFileSync(join(root, path), "utf8")
    const copies = path.endsWith(".html") ? 2 : 1
    checkPreview(original, current, copies, path)
    checkPreview(changed.get(path), next, copies, path)
    if (path.endsWith(".html")) {
      // The mobile layout groups arguments in spans. Check the exact copyable
      // text, including the spaces between arguments, on both release pins.
      for (const [html, pin] of [[original, current], [changed.get(path), next]]) {
        const command = html.match(/<div class="manual-start">.*?<code>(.*?)<\/code>/s)?.[1]
        assert.equal(command?.replaceAll(/<\/?span>/g, ""), `npx --yes smithers-ci@${pin} inventory`, path)
      }
    }
    // The prompt copies and the homepage command hold the only literal versions.
    const pins = original.match(/smithers-ci@v?\d[\w.-]*/g)
    assert.deepEqual(pins, Array(path.endsWith(".html") ? copies + 1 : copies).fill("smithers-ci@" + current), path)
    assert.equal(changed.get(path), original.replaceAll("smithers-ci@" + current, "smithers-ci@" + next), path)
    assert.equal(runtime.has(path), false, path)
  }
  for (const [path, text] of changed) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const history = text => text.split("## Historical release evidence")[1]
  assert.equal(history(changed.get("PRERELEASE.md")), history(readFileSync(join(root, "PRERELEASE.md"), "utf8")))
  assert.equal(installedPin(dir), next)
  assert.equal(projections(dir, next).size, 0)
})
