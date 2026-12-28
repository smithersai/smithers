import { installedPin } from "./public-install.mjs"
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8")
const page = (name) => read(`../docs/app/pages/${name}.md`)

test("the CI guides start with free Linux replay and keep Cloud access invitation-only", () => {
  const guide = page("quickstart")
  const inventory = `npx --yes smithers-ci@${installedPin()} inventory`
  const replay = `npx --yes smithers-ci@${installedPin()} --commits 10`
  const steps = [
    "bwrap --ro-bind / / true",
    "bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc -- true",
    "git rev-list --first-parent --count --max-count=11 HEAD",
    inventory,
    replay
  ]
  const benchmark = read("../../../packages/ci/docs/getting-started/quickstart.md")
  for (const [i, step] of steps.entries()) {
    assert.ok(benchmark.includes(step), step)
    assert.ok(guide.includes(step), step)
    if (i) assert.ok(guide.indexOf(steps[i - 1]) < guide.indexOf(step), step)
  }
  for (const text of [guide, page("welcome"), page("self-host"), read("../docs/installation.mdx")]) {
    assert.match(text, /Linux/)
    assert.match(text, /bubblewrap/)
    assert.match(text, /free.*no signup/i)
    assert.ok(text.includes(`smithers-ci@${installedPin()} --commits 10`))
    assert.match(text, /invite-only.*private waitlist.*https:\/\/ci\.smithers\.sh\/invite/i)
    assert.doesNotMatch(text, /Hosted Sandbox Preview|Open a sandbox|Sign in with GitHub|smithers-ci@1\.0\.0-rc\.23/)
  }
  assert.ok(guide.includes("Node.js " + read("../../../.node-version").trim()))
  assert.match(guide, /history you trust/)
  assert.match(page("self-host"), /Homebrew host package is unreleased/)
  assert.match(page("local-quickstart"), /Linux VM or runner/)
})

test("the README, local quickstart and homepage give one published terminal path", () => {
  const { cli, terminal } = JSON.parse(read("../src/data/project.json")).install
  for (const [name, text] of [["README.md", read("../../../README.md")], ["local-quickstart.md", page("local-quickstart")]]) {
    const section = text.split("## Start in your terminal\n")[1]?.split("\n## ")[0]
    assert.ok(section, `${name} must have the terminal path`)
    let previous = -1
    for (const step of [cli, "codex login", terminal.openaiLogin, `\n${terminal.start}\n`, terminal.task]) {
      const index = section.indexOf(step)
      assert.ok(index > previous, `${name}: ${step.trim()}`)
      previous = index
    }
    assert.match(section, new RegExp(`Node\\.js ${terminal.node.replaceAll(".", "\\.")} or later`), name)
    assert.ok(section.includes(`${terminal.start} --approve ask`), name)
  }
  assert.match(page("local-quickstart"), /^### Connect a model$/m, "the README and homepage link to this section")
  // The homepage build fills its fields from project.json, so the page itself holds no pin to refresh.
  const homepage = read("../../sh/index.html")
  assert.match(homepage, /<code>\{\{cliInstall\}\}<\/code>/)
  assert.match(homepage, /href="\/docs\/local-quickstart\/#connect-a-model"/)
  assert.doesNotMatch(homepage, /@smthrs\/cli@/)
})

// Remove this once the published pin includes the command.
test("public pages do not offer the unreleased practice command", () => {
  const pages = ["../../../README.md", "../docs/installation.mdx", "../../sh/index.html", "../../sh/src/localPath.ts", "../src/data/project.json"]
  for (const path of pages) assert.doesNotMatch(read(path), /smthrs try\b/, path)
  for (const name of ["welcome", "quickstart", "local-quickstart"]) assert.doesNotMatch(page(name), /smthrs try\b/, name)
  const guide = read("../../../packages/smithers/docs/quickstart.md")
  const unreleased = guide.split("## Unreleased: practice a repair without a model\n")[1]?.split("\n## ")[0]
  assert.match(unreleased ?? "", /not in the published CLI yet/)
  assert.doesNotMatch(guide.replace(unreleased, ""), /smthrs try\b/, "the command stays in its unreleased section")
})

test("personal flows, settings and chat belong to the separate web app", () => {
  for (const name of ["welcome", "quickstart", "flows", "commands", "settings", "operator"]) {
    assert.match(page(name), /apps\/mvp/, name)
    assert.doesNotMatch(page(name), /https:\/\/smithers\.sh\/app\/(?:flows|settings)/)
  }
})

test("web app upgrade checks use the deployment origin", () => {
  const guide = read("../../mvp/docs/infrastructure.md")
  const upgrade = guide.split("### Device data across a deploy")[1].split("### The deploy smoke")[0]
  assert.doesNotMatch(upgrade, /https:\/\/smithers\.sh\b/)
  assert.match(upgrade, /E2E_PROD_URL.*\/version\.json/)
  assert.match(upgrade, /APP_DOMAIN/)
  assert.match(upgrade, /workers\.dev/)
})
