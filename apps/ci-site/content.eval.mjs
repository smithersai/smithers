// node --test apps/ci-site/content.eval.mjs
// The homepage's structured content, the pinned command every surface shows,
// and the built page agree. No Markdown prose is parsed here.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { atLeast, attachRelease, previewRelease, releaseCommand } from "../../packages/ci/scripts/site/preview.ts"
import { contentVersion, docPrompts, release, scenarios, shapes } from "../../packages/ci/scripts/site/content.mjs"

const site = new URL("../../packages/ci/", import.meta.url)
const homepage = readFileSync(new URL("docs/splash/index.html", site), "utf8")
const css = readFileSync(new URL("scripts/site/landing.css", site), "utf8")

test("release candidates sort before their final release and after earlier candidates", () => {
  for (const [version, since, expected] of [
    ["1.0.0-rc.31", "1.0.0-rc.31", true],
    ["1.0.0-rc.32", "1.0.0-rc.31", true],
    ["1.0.0-rc.9", "1.0.0-rc.10", false],
    ["1.0.0", "1.0.0-rc.40", true],
    ["1.0.0-rc.40", "1.0.0", false],
    ["1.2.0", "1.10.0", false],
    ["2.0.0", "1.99.99", true],
    ["0.9.9", "1.0.0-rc.1", false]
  ]) assert.equal(atLeast(version, since), expected, version + " ≥ " + since)
})

test("the pinned command advertises attach only from the first release that has it", () => {
  assert.deepEqual(releaseCommand("1.0.0-rc.31", null),
    { version: "1.0.0-rc.31", verb: "inventory", command: "npx --yes smithers-ci@1.0.0-rc.31 inventory" })
  assert.equal(releaseCommand("1.0.0-rc.31", "1.0.0-rc.32").verb, "inventory")
  assert.equal(releaseCommand("1.0.0-rc.32", "1.0.0-rc.32").command, "npx --yes smithers-ci@1.0.0-rc.32 attach")
  assert.deepEqual(release, { ...previewRelease(), attach: previewRelease().verb === "attach" })
  assert.equal(release.attach, attachRelease !== null && atLeast(release.version, attachRelease))
})

test("the homepage shows the pinned command once and says when attach is unreleased", () => {
  const code = [...homepage.matchAll(/<div class="manual-start" data-verb="(\w+)"><code>(.*?)<\/code>/gs)]
  assert.equal(code.length, 1)
  assert.equal(code[0][1], release.verb)
  assert.equal(code[0][2].replaceAll(/<\/?span>/g, ""), release.command)
  assert.equal(homepage.includes('class="release-note"'), !release.attach)
})

test("four walkthrough scenarios each have a CSS panel, a static ordered list and a fragment", () => {
  assert.equal(contentVersion, 1)
  assert.deepEqual(scenarios.map(({ id }) => id), ["leapfrog", "guard", "queue", "cache"])
  for (const { id, steps } of scenarios) {
    assert.ok(css.includes('[value="' + id + '"]:checked) [data-scenario="' + id + '"]'), id)
    assert.match(homepage, new RegExp('<section class="scenario" id="scenario-' + id + '"'))
    assert.ok(steps.every(([shape]) => shape in shapes), id)
  }
  assert.equal([...homepage.matchAll(/<ol class="steps">/g)].length, scenarios.length)
  assert.equal([...homepage.matchAll(/<input type="radio" name="scenario"/g)].length, scenarios.length)
  assert.match(homepage, /<input type="radio" name="scenario" value="leapfrog" aria-controls="scenario-leapfrog" checked/)
})

test("UNRUN is named, never shown as a pass, and repair probes keep their origin", () => {
  const steps = id => scenarios.find(item => item.id === id).steps
  assert.ok(steps("queue").some(([shape, state]) => shape === "unrun" && state === "UNRUN · Ultra-Fast Mode"))
  assert.deepEqual(steps("guard").filter(([, state]) => /originally UNRUN/.test(state)).map(([, state]) => state),
    ["Probe pass (originally UNRUN)", "Probe fail (originally UNRUN)"])
  for (const { steps: list } of scenarios) {
    for (const [shape, state] of list) if (/UNRUN/.test(state)) assert.notEqual(shape, "safe", state)
  }
})

test("the homepage makes no speedup claim and has no private factory routes", () => {
  const text = homepage.replace(/<(style|script)\b[^>]*>[^]*?<\/\1>/g, "").replace(/<[^>]+>/g, " ")
  assert.doesNotMatch(text, /\d+(?:\.\d+)?\s*[×x]\b|\d+(?:\.\d+)?%\+|\d+(?:\.\d+)?% (?:faster|sooner|less)|free forever/i)
  assert.doesNotMatch(homepage, /href="\/[^"]*\/ci(?:\/|")|\/api\/(?:factory|repos)/)
})

test("each declared doc prompt names the pages that must carry it", () => {
  assert.deepEqual(docPrompts.map(({ id }) => id), ["benchmark", "pnpm", "t3code"])
  for (const { pages } of docPrompts) for (const page of pages) assert.match(page, /^docs\/.+\.md$/)
})
