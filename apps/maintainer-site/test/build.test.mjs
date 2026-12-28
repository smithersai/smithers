import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { splitFrontmatter } from "../markdown.mjs"
import { hasHomeCounts } from "../screenshot-checks.mjs"

const siteSource = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const workSource = resolve(siteSource, "../mvp/docs/work")
const statuses = ["idea", "todo", "designing", "in-progress", "blocked", "done"]
const note = (status) => `---\ntitle: Example\nstatus: ${status}\narea: app\n---\n\nFinished work.\n`

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "maintainer-build-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const site = join(root, "apps/maintainer-site")
  const work = join(root, "apps/mvp/docs/work")
  const out = join(root, "site")
  mkdirSync(site, { recursive: true })
  mkdirSync(work, { recursive: true })
  for (const path of ["checked-file.mjs", "build.mjs", "markdown.mjs", "client"]) cpSync(join(siteSource, path), join(site, path), { recursive: true })
  for (const status of statuses) writeFileSync(join(work, `${status}.md`), note(status))
  mkdirSync(join(work, "evidence"), { recursive: true })
  writeFileSync(join(work, "evidence/historical.md"), note("completed"))
  mkdirSync(join(root, "gifs"))
  return {
    root,
    work,
    read: (path) => readFileSync(join(out, path), "utf8"),
    build: (...args) => spawnSync(process.execPath, [join(site, "build.mjs"), ...args], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, MAINTAINER_SITE_OUT: out, MAINTAINER_SITE_GIFS: join(root, "gifs") },
    }),
  }
}
const data = (f) => JSON.parse(f.read("assets/data.js").slice("window.SITE = ".length, -2))

test("work board puts finished work in Done and excludes it from the open count", (t) => {
  const f = fixture(t)
  const result = f.build()
  assert.equal(result.status, 0, result.stderr)
  const board = data(f)
  assert.deepEqual(board.workStatuses.map((column) => column.id), statuses)
  assert.deepEqual(board.work.map((item) => item.status).sort(), [...statuses].sort())
  assert.deepEqual(board.work.filter((item) => item.status === "done").map((item) => item.path), ["apps/mvp/docs/work/done.md"])
  assert.match(f.read("index.html"), /data-view="work">Work <span class="count">5<\/span>/)
  assert.ok(board.notes.some((item) => item.path === "apps/mvp/docs/work/evidence/historical.md"))
})

test("work-note validation rejects unsupported values without replacing the published board", (t) => {
  const f = fixture(t)
  assert.equal(f.build().status, 0)
  const published = f.read("assets/data.js")
  const index = f.read("index.html")
  for (const status of ["complete", "completed", "review", "in-review", "DONE", "unknown", "", '""', "[]", "[done]"]) {
    writeFileSync(join(f.work, "invalid.md"), note(status))
    const result = f.build()
    assert.notEqual(result.status, 0, `status ${status} must be rejected`)
    assert.match(result.stderr, /work note apps\/mvp\/docs\/work\/invalid\.md: status .* is not one of idea, todo, designing, in-progress, blocked, done/)
    assert.equal(f.read("assets/data.js"), published)
    assert.equal(f.read("index.html"), index)
  }
})

test("notes without a status keep their warning and remain open", (t) => {
  const f = fixture(t)
  for (const source of ["# Missing metadata\n", "---\ntitle: Missing status\narea: app\n---\n"]) {
    writeFileSync(join(f.work, "missing.md"), source)
    const result = f.build()
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stderr, /status \(none\) is not one of/)
    assert.equal(data(f).work.find((item) => item.path.endsWith("/missing.md")).status, "unknown")
    assert.match(f.read("index.html"), /data-view="work">Work <span class="count">6<\/span>/)
  }
})

test("repository work-note status values use the board vocabulary", () => {
  const invalid = []
  for (const path of readdirSync(workSource).filter((path) => path.endsWith(".md"))) {
    const { data } = splitFrontmatter(readFileSync(join(workSource, path), "utf8"))
    if (data && "status" in data && !statuses.includes(data.status)) invalid.push({ path, status: data.status })
  }
  assert.deepEqual(invalid, [])
})

test("the home screenshot check requires all three positive counts", () => {
  assert.equal(hasHomeCounts(["1", "2", "3"]), true)
  assert.equal(hasHomeCounts([" 12 ", "100", "9"]), true)
  for (const counts of [[], ["1"], ["1", "2"], ["1", "2", "3", "4"], ["1", "0", "3"], ["1", "-2", "3"], ["1", "", "3"], ["1", "notes", "3"]])
    assert.equal(hasHomeCounts(counts), false, JSON.stringify(counts))
})

test("build rejects external note and asset symlinks, symlinked parents and private image inputs", (t) => {
  const outside = mkdtempSync(join(tmpdir(), "outside-build-"))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  for (const kind of ["note", "image", "parent", "private"]) {
    const f = fixture(t)
    assert.equal(f.build().status, 0)
    const published = f.read("assets/data.js")
    writeFileSync(join(outside, "sentinel.md"), "private sentinel")
    writeFileSync(join(outside, "sentinel.png"), "private sentinel")
    if (kind === "note") symlinkSync(join(outside, "sentinel.md"), join(f.work, "alias.md"))
    else {
      const path = kind === "parent" ? "alias/sentinel.png" : kind === "private" ? ".env.png" : "alias.png"
      if (kind === "parent") symlinkSync(outside, join(f.work, "alias"))
      else if (kind === "image") symlinkSync(join(outside, "sentinel.png"), join(f.work, path))
      else writeFileSync(join(f.work, path), "private sentinel")
      writeFileSync(join(f.work, "idea.md"), note("idea") + `\n![asset](${path})\n`)
    }
    const result = f.build()
    assert.notEqual(result.status, 0, kind)
    assert.equal(f.read("assets/data.js"), published)
  }
})

test("build copies a valid referenced PNG with an uppercase extension", (t) => {
  const f = fixture(t)
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  )
  writeFileSync(join(f.work, "diagram.PNG"), png)
  writeFileSync(join(f.work, "idea.md"), note("idea") + "\n![diagram](diagram.PNG)\n")
  const result = f.build()
  assert.equal(result.status, 0, result.stderr)
  const idea = data(f).notes.find((item) => item.path === "apps/mvp/docs/work/idea.md")
  assert.ok(idea)
  assert.match(idea.html, /src="files\/apps\/mvp\/docs\/work\/diagram\.PNG"/)
  assert.deepEqual(
    readFileSync(resolve(f.work, "../../../../site/files/apps/mvp/docs/work/diagram.PNG")),
    png,
  )
})

test("build rejects an image with a mismatched signature without replacing the published board", (t) => {
  const f = fixture(t)
  assert.equal(f.build().status, 0)
  const published = f.read("assets/data.js")
  writeFileSync(join(f.work, "diagram.png"), "not a PNG")
  writeFileSync(join(f.work, "idea.md"), note("idea") + "\n![diagram](diagram.png)\n")
  const result = f.build()
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Rejected image: .*diagram\.png/)
  assert.equal(f.read("assets/data.js"), published)
})

test("front matter cannot paste the note's HTML into an attribute", (t) => {
  const f = fixture(t)
  const body = "\n[a](<https://example.com/ onmouseover=window.PWNED=1 x=1>)\n\n# X\n"
  writeFileSync(join(f.work, "note.md"), "---\ntitle: X\nstatus: todo\narea: app\nbudget: costs $$5 and $&\nlinks:\n  - no$`file\n---\n" + body)
  const result = f.build()
  assert.equal(result.status, 0, result.stderr)
  const { html } = data(f).notes.find((item) => item.path.endsWith("/note.md"))
  assert.match(html, /<dd>costs \$\$5 and \$&amp;<\/dd>/)
  assert.match(html, /title="Missing: apps\/mvp\/docs\/work\/no\$`file"/)
  // Every tag, its quoted values removed: no attribute may be an event handler.
  for (const [tag] of html.matchAll(/<[a-z](?:"[^"]*"|[^">])*>/g)) assert.doesNotMatch(tag.replace(/"[^"]*"/g, '""'), /\son\w+=/, tag)
})

test("a file in the GIF folder that is not a GIF is skipped with a warning", (t) => {
  const f = fixture(t)
  cpSync(join(siteSource, "test/fixtures/repo/gifs/flow.gif"), join(f.root, "gifs/whole.gif"))
  writeFileSync(join(f.root, "gifs/partial.gif"), "GIF8")
  const result = f.build()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /warning: Rejected image: partial\.gif/)
  assert.deepEqual(data(f).flows.map((flow) => flow.name), ["whole"])
  assert.deepEqual(readdirSync(join(f.root, "site/gifs")), ["whole.gif"])
})

test("a doc about private keys builds, and an unknown flag builds nothing", (t) => {
  const f = fixture(t)
  writeFileSync(join(f.work, "private-key-rotation.md"), note("todo"))
  const mistyped = f.build("--chek")
  assert.equal(mistyped.status, 2)
  assert.match(mistyped.stderr, /Unknown argument: --chek/)
  assert.deepEqual(readdirSync(f.root).includes("site"), false)
  const result = f.build()
  assert.equal(result.status, 0, result.stderr)
  assert.ok(data(f).notes.some((item) => item.path.endsWith("/private-key-rotation.md")))
  assert.deepEqual(readdirSync(join(f.root, "site")).sort(), ["assets", "files", "gifs", "index.html"])
})
