import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { extract } from "../../src/MarkdownCodeBlocks.ts"

const fence = (language, title, body) =>
  "```" + language + (title === undefined ? "" : ` title="${title}"`) + "\n" + body + "```\n"
test("CRLF tutorials retain ordered titled concatenation and fragment accounting", () => {
  const page = fence("typescript", "src/a.ts", "export const value=40\n") + "```ts fragment\nnot valid syntax\n```\n" +
    fence("ts", "src/a.ts", "export const answer=value+2\n") + fence("js", undefined, "console.log(42)\n")
  const expected = {
    files: [{ path: "src/a.ts", content: "export const value=40\n\nexport const answer=value+2\n" }, {
      path: "block-3.ts",
      content: "console.log(42)\n"
    }],
    blocks: 4,
    standalone: 1,
    titled: 1,
    fragments: 1
  }
  assert.deepEqual(extract(page, ["ts", "js"]), expected)
  assert.deepEqual(extract(page.replaceAll("\n", "\r\n"), ["ts", "js"]), expected)
})

test("unsafe titles and reserved standalone names refuse instead of writing outside scratch", () => {
  for (
    const title of [
      "",
      "/outside.ts",
      "../outside.ts",
      "a/../b.ts",
      "a//b.ts",
      "./a.ts",
      "a/",
      "C:/a.ts",
      "a\\b.ts",
      "block-0.ts"
    ]
  ) assert.throws(() => extract(fence("ts", title, "const x=1\n"), ["ts"]), /relative path|collides/)
  assert.equal(extract(fence("ts", "..safe/a.ts", "const x=1\n"), ["ts"]).files[0].path, "..safe/a.ts")
})

test("seed 0xc21f: 800 generated pages agree with file aggregation oracle for LF and CRLF", () => {
  let state = 0xc21f
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  for (let trial = 0; trial < 800; trial++) {
    const count = next(12) + 1, expected = new Map()
    let page = "intro\n", fragments = 0, standalone = 0
    for (let i = 0; i < count; i++) {
      const kind = next(4), body = `const value${i}=${next(1000)}\n`
      if (kind === 0) {
        page += "```ts fragment\n" + body + "```\n"
        fragments++
        continue
      }
      const title = kind === 1 ? undefined : `src/file${next(4)}.ts`, name = title ?? `block-${i}.ts`
      page += fence(i % 2 ? "typescript" : "ts", title, body)
      if (title === undefined) standalone++
      const previous = expected.get(name)
      expected.set(name, previous === undefined ? body : previous + "\n" + body)
    }
    const oracle = {
      files: [...expected].map(([path, content]) => ({ path, content })),
      blocks: count,
      standalone,
      titled: expected.size - standalone,
      fragments
    }
    assert.deepEqual(extract(page, ["ts"]), oracle, `LF seed=0xc21f trial=${trial}`)
    assert.deepEqual(extract(page.replaceAll("\n", "\r\n"), ["ts"]), oracle, `CRLF seed=0xc21f trial=${trial}`)
  }
})

test("actual CRLF page extracts an executable multi-fence JavaScript tutorial into scratch", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildcli-history-markdown-"))
  try {
    const page = (fence("js", "src/tutorial.mjs", "const value=40\n") +
      fence("javascript", "src/tutorial.mjs", "process.stdout.write(String(value+2))\n")).replaceAll("\n", "\r\n")
    const result = extract(page, ["js"])
    assert.equal(result.blocks, 2)
    assert.equal(result.files.length, 1)
    for (const file of result.files) {
      const path = join(root, file.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, file.content)
    }
    const child = spawnSync(process.execPath, [join(root, "src/tutorial.mjs")], { encoding: "utf8", timeout: 10000 })
    assert.equal(child.status, 0, child.stderr)
    assert.equal(child.stdout, "42")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
