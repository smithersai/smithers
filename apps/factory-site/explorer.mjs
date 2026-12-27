import { replayScript, validateRepository } from "./repository-build.mjs"
import { bundle } from "./workshop-build.mjs"
import { discover } from "./discovery.mjs"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import { art, skyline } from "../mvp/scripts/factory/web/art.js"

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8")
const assets = "../mvp/scripts/factory/web/"
const mark = "data:image/svg+xml;base64," + Buffer.from(read(assets + "mark.svg")).toString("base64")
export const releases = {
  tevm: ["evmts", "20ec5313d2272defc115a0fdbe4cf93d1df8a688", "effect"],
  smithers: ["smithersai", "4443f3955721701f7db07ac9ab3947ca38e80f2c", "serial"]
}

export function validate(product, recording) {
  const [owner, revision, alternate] = releases[product]
  assert.equal(recording.schema, "smithers/explorer/1")
  assert.equal(recording.product, product)
  const { variants } = recording
  assert.deepEqual(
    variants.map((v) => v.profile),
    ["default", alternate]
  )
  for (const { steps, checks, demo } of variants) {
    if (product === "tevm") assert.deepEqual(demo, { chainId: "0x7a69", balance: "0x2a", restored: "0x0" })
    else
      assert.deepEqual(
        demo.map((run) => [run.values.sum, run.hits]),
        [
          [63, 0],
          [63, 4]
        ]
      )
    assert(
      checks.compile === true && checks.acceptance === true && Number.isSafeInteger(checks.unit) && checks.unit > 0
    )
    assert.equal(steps.length, 13)
    assert.equal(new Set(steps.map((s) => s.id)).size, steps.length)
    assert.equal(new Set(steps.map((s) => s.path)).size, steps.length)
    for (const { id, key, path, sha256, text } of steps) {
      assert.match(id, /^[a-z][a-z0-9-]+$/)
      assert.match(key, /^key1_[a-f0-9]{64}$/)
      assert.match(path, /^(settings\.json|(src|docs|tests)\/[a-z][a-z0-9.-]+)$/)
      assert.equal(createHash("sha256").update(text).digest("hex"), sha256, path)
    }
  }
  assert.deepEqual(
    variants[0].steps.map((s) => s.id),
    variants[1].steps.map((s) => s.id)
  )
  assert(
    variants[0].steps.some((s, i) => s.sha256 !== variants[1].steps[i].sha256),
    "Expected distinct outputs"
  )
  return { owner, revision, variants, license: read("recordings/" + product + "-LICENSE.txt") }
}

export async function explorer(defaultProject) {
  const trees = {}
  for (const [id, [, revision]] of Object.entries(releases)) {
    const tree = JSON.parse(read("recordings/" + id + "-tree.json"))
    assert.equal(tree.revision, revision)
    assert(tree.commits[revision])
    for (const { author, subject, date } of Object.values(tree.commits)) {
      assert.match(author, /\S/)
      assert.match(subject, /\S/)
      assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
    }
    for (const entry of tree.entries) {
      assert.match(entry.path, /^[\w./-]+$/)
      assert.match(entry.commit, /^[0-9a-f]{40}$/)
      assert(tree.commits[entry.commit])
      if (entry.text !== undefined) assert.equal(Buffer.byteLength(entry.text), entry.bytes)
    }
    trees[id] = tree
  }
  const recordings = Object.fromEntries(
    Object.keys(releases).map((id) => [id, validate(id, JSON.parse(read("recordings/" + id + ".json")))])
  )
  const refresh = {}
  for (const [id, recording] of Object.entries(recordings)) {
    const check = JSON.parse(read("refresh-" + id + ".json"))
    assert.equal(check.revision, recording.revision)
    assert.equal(
      check.recordingSha256,
      createHash("sha256")
        .update(read("recordings/" + id + ".json"))
        .digest("hex")
    )
    assert.equal(check.compared, 26)
    assert.match(check.compare, /^https:\/\/github\.com\//)
    assert.match(check.previousProof.recording, /^https:\/\/github\.com\//)
    refresh[id] = check
  }
  const style =
    read(assets + "style.css")
      .replace(/@font-face\s*\{[^}]+\}/g, "")
      .replaceAll(":root", ":host")
      .replaceAll("body.night", ":host(.night)")
      .replace(/^body\s*\{/m, ":host {") +
    read("explorer.css") +
    read("discovery.css") +
    read("workshop.css") +
    read("workspace.css") +
    read("repository-lesson.css")
  // Keep the reviewer API and its session state entirely outside the public build.
  const payload = JSON.stringify({
    repository: await validateRepository(JSON.parse(read("recordings/smithers-repository.json"))),
    repositoryLicense: read("../../LICENSE"),
    refresh,
    core: Buffer.from(await bundle(recordings)).toString("base64"),
    cli: read("workshop-node.mjs"),
    defaultProject,
    trees,
    recordings,
    mark,
    style,
    scene: skyline().replace("/icon.svg", mark),
    plates: [0, 1, 2, 3, 4].map(art)
  }).replaceAll("<", "\\u003c")
  return `<div id="projects" hidden></div><script>(() => {
    const archive = ${payload}
    ${discover.toString()}
    ${read("discovery.js")}
    ${read("voice.js")}
    ${read("workspace.js")}
    ${read("workshop.js")}
    ${replayScript()}
    ${read("repository-lesson.js")}
    ${read("repository.js")}
    ${read("explorer.js")}
  })()</script>`
}
