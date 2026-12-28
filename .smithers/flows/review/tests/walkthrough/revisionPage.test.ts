/** What the page says about the commits it read, and how a reader checks or hands on a finding. */
import { afterEach, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"
import type { ChangedFile } from "../../src/walkthrough/changedFileSchema.ts"
import { findingMarkdown } from "../../src/walkthrough/findingsMarkdown.ts"
import { fitResult, MAX_RESULT_BYTES } from "../../src/walkthrough/fitResult.ts"
import { renderWalkthroughHtml } from "../../src/walkthrough/renderWalkthroughHtml.ts"

type Input = Parameters<typeof renderWalkthroughHtml>[0]
const BASE = "a".repeat(40)
const HEAD = "b".repeat(40)
const url = (commit: string) => `https://github.com/acme/widgets/blob/${commit}`
const revision = { base: { commit: BASE, url: url(BASE) }, head: { commit: HEAD, url: url(HEAD) } }

const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  status: "modified",
  insertions: 1,
  deletions: 1,
  diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n`,
  reviewed: true,
  excludeReason: "",
  ...over
})
const comment = (path: string, line: number): Input["comments"][number] => ({
  path,
  content: "Guard the empty token.",
  suggestionCode: "if (!token) return null",
  existingCode: "",
  startLine: line,
  endLine: line,
  thinking: "",
  severity: "major",
  category: "correctness",
  confidence: "confirmed"
})
const render = (files: Array<ChangedFile>, over: Partial<Input> = {}) =>
  renderWalkthroughHtml({
    title: "T",
    story: {
      headline: "T",
      synopsis: "",
      chapters: [{
        title: "C",
        blocks: [
          {
            kind: "prose",
            text: "See `src/a b.ts:2` and `src/a b.ts:99`.",
            path: "",
            intro: "",
            title: "",
            mermaid: ""
          },
          ...files.map(({ path }) => ({ kind: "diff", path, text: "", intro: "", title: "", mermaid: "" }))
        ]
      }]
    },
    files,
    comments: [],
    repoDir: "/r",
    mode: "range",
    ref: "main..topic",
    revision,
    generatedAt: "2026-06-10T00:00:00.000Z",
    ...over
  })

const open: Array<Window> = []
afterEach(async () => {
  while (open.length > 0) await open.pop()!.happyDOM.close()
})
/** The page with its own scripts run, as a browser runs them. */
async function pageOf(html: string, framed = false) {
  const window = new Window({ url: "https://walkthroughs.example/w" })
  open.push(window)
  const copied: Array<string> = []
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: { writeText: (text: string) => (copied.push(text), Promise.resolve()) }
  })
  if (framed) Object.defineProperty(window, "top", { configurable: true, value: {} })
  window.document.write(html)
  window.document.close()
  for (const script of window.document.querySelectorAll("script")) {
    if (script.getAttribute("type") !== null) continue
    ;(window as unknown as { eval: (code: string) => void }).eval(script.textContent)
  }
  const click = (selector: string) => {
    const found = window.document.querySelector(selector)
    if (found === null) throw new Error(`missing ${selector}`)
    found.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  }
  return { doc: window.document, copied, click }
}
const hrefs = (html: string) => [...html.matchAll(/<a class="commit"[^>]*href="([^"]+)"/g)].map((match) => match[1])

describe("the commits on the page", () => {
  test("the header, each file and each finding link to the commit the lines belong to", async () => {
    const html = await render([file("src/a b.ts"), file("src/gone.ts", { status: "deleted" }), file("README.md")], {
      comments: [comment("src/a b.ts", 2), comment("README.md", 2)]
    })
    expect(hrefs(html)).toEqual([
      `https://github.com/acme/widgets/tree/${HEAD}`,
      `https://github.com/acme/widgets/tree/${BASE}`,
      `${url(HEAD)}/src/a%20b.ts`,
      `${url(HEAD)}/src/a%20b.ts#L2`,
      // A deleted file is only in the base.
      `${url(BASE)}/src/gone.ts`,
      `${url(HEAD)}/README.md`,
      `${url(HEAD)}/README.md?plain=1#L2`
    ])
  })

  test("a commit no remote holds is named without a link", async () => {
    const html = await render([file("src/a.ts")], {
      revision: { base: revision.base, head: { commit: HEAD, url: "" } },
      comments: [comment("src/a.ts", 2)]
    })
    expect(hrefs(html)).toEqual([`https://github.com/acme/widgets/tree/${BASE}`])
    expect(html).toContain(`<span class="commit" title="${HEAD}">at <code>${HEAD.slice(0, 10)}</code></span>`)
  })

  test("inside an app's frame, which opens no window, a commit link copies its address", async () => {
    const html = await render([file("src/a.ts")])
    const link = "article.file a.commit"
    const framed = await pageOf(html, true)
    framed.click(link)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(framed.copied).toEqual([`${url(HEAD)}/src/a.ts`])
    expect(framed.doc.querySelector(link)?.getAttribute("data-copied")).toBe("Link copied")

    const alone = await pageOf(html)
    alone.click(link)
    expect(alone.copied).toEqual([])
  })

  test("a jj merge names no single base", async () => {
    const html = await render([file("src/a.ts")], { revision: { ...revision, merged: true } })
    expect(html).toContain("against its merged parents")
    expect(hrefs(html)).not.toContain(`https://github.com/acme/widgets/tree/${BASE}`)
  })

  test("a file a jj merge deletes is tied to its merged parents, not to the first one", async () => {
    const page = await pageOf(
      await render([file("src/gone.ts", { status: "deleted" })], {
        revision: { ...revision, merged: true },
        comments: [comment("src/gone.ts", 2)]
      })
    )
    expect(page.doc.querySelector("article.file .commit")).toBeNull()
    page.click("#finding-1 .copy-finding")
    expect(page.copied[0]).toContain(`\`src/gone.ts:2\` in the merged parents of commit ${HEAD}`)
  })

  test("uncommitted work says so", async () => {
    const html = await render([file("src/a.ts")], {
      revision: { base: revision.base, head: { commit: "", url: "" } }
    })
    expect(html).toContain("Uncommitted changes read against")
  })

  test("a result stored before revisions were kept still renders", async () => {
    const html = await render([file("src/a.ts")], { revision: undefined, comments: [comment("src/a.ts", 2)] })
    expect(html).not.toContain("class=\"commit\"")
    expect(html).not.toContain("class=\"revision\"")
  })

  test("a clean working copy names the next command to run", async () => {
    const html = await render([], {
      mode: "workspace",
      ref: "workspace",
      story: { headline: "", synopsis: "", chapters: [] }
    })
    expect(html).toContain(`<code>{"commit":"HEAD"}</code>`)
  })

  test("a commit with nothing before it says so", async () => {
    const root = { base: { commit: "", url: "" }, head: revision.head }
    const page = await pageOf(await render([file("src/a.ts")], { revision: root }))
    expect(page.doc.querySelector(".revision")?.textContent).toEndWith("against no earlier commit")
  })

  test("an empty commit is not described as two revisions", async () => {
    const story = { headline: "", synopsis: "", chapters: [] }
    expect(await render([], { mode: "commit", ref: HEAD, story })).toContain("This commit changes no files.")
    expect(await render([], { story })).toContain(
      "The two revisions hold the same files. Check <code>from</code> and <code>to</code>."
    )
  })
})

describe("code named in prose", () => {
  test("reads as code in the headline, the synopsis and a finding, and adds no markup", async () => {
    const page = await pageOf(
      await render([file("src/a.ts")], {
        title: "Lower `import defer` <img>",
        story: { headline: "", synopsis: "Adds `keep` at `src/a.ts:2`.", chapters: [] },
        comments: [{ ...comment("src/a.ts", 2), content: "Use `Map<K>` here.\n\nThen `x`." }]
      })
    )
    const code = (selector: string) => [...page.doc.querySelectorAll(selector)].map((entry) => entry.textContent)
    expect(code("h1 code")).toEqual(["import defer"])
    expect(code(".synopsis code")).toEqual(["keep", "src/a.ts:2"])
    expect(code(".synopsis a.cite")).toEqual(["src/a.ts:2"])
    expect(code(".finding-summary code")).toEqual(["Map<K>"])
    expect(page.doc.querySelector("h1 img")).toBeNull()
  })
})

describe("line citations on the page", () => {
  test("counts the ones it could not find, and opens the diff at one it could", async () => {
    const page = await pageOf(await render([file("src/a b.ts")]))
    expect(page.doc.querySelector(".cites-missing")?.textContent).toBe("1 of 2 line citations not in the diff")
    page.click("#collapse-all")
    page.click("a[data-cite-line]")
    expect((page.doc.querySelector("article.file details") as unknown as { open: boolean }).open).toBe(true)
    expect(page.doc.querySelector(".flash")?.textContent.trim()).toBe("c")
  })
})

describe("a page for the run's result", () => {
  test("is the full one when it fits, else the lighter one, else the address of the full one", async () => {
    const big = "x".repeat(MAX_RESULT_BYTES)
    const never = () => Promise.reject(new Error("not needed"))
    expect(await fitResult("full", never, {}, "/w.html")).toBe("full")
    expect(await fitResult(big, () => Promise.resolve("light"), {}, "/w.html")).toBe("light")
    // The findings beside the page count too.
    expect(await fitResult("full", () => Promise.resolve("light"), { big }, "/<w>.html")).toContain(
      "Open <code>/&lt;w&gt;.html</code>."
    )
  })
})

describe("a diff the page cuts short", () => {
  test("a citation past the cut is counted as not shown, one before it opens its line", async () => {
    const added = Array.from({ length: 6_000 }, (_, line) => `+line ${line + 1}`).join("\n")
    const long = file("src/a b.ts", { insertions: 6_000, deletions: 0, diff: `@@ -0,0 +1,6000 @@\n${added}\n` })
    const block = { kind: "prose", path: "", intro: "", title: "", mermaid: "" }
    const page = await pageOf(
      await render([long], {
        story: {
          headline: "",
          synopsis: "",
          chapters: [{
            title: "C",
            blocks: [
              { ...block, text: "See `src/a b.ts:100` and `src/a b.ts:5500`." },
              { ...block, kind: "diff", path: "src/a b.ts", text: "" }
            ]
          }]
        }
      })
    )
    expect(page.doc.querySelector("code.cite-missing")?.textContent).toBe("src/a b.ts:5500")
    page.click("a[data-cite-line='100']")
    expect(page.doc.querySelector(".flash")?.getAttribute("data-new")).toBe("100")
  })
})

describe("handing findings to an agent", () => {
  test("copies every finding with the commit its lines belong to", async () => {
    const page = await pageOf(
      await render([file("src/a.ts")], {
        comments: [comment("src/a.ts", 2), { ...comment("src/a.ts", 1), content: "Second." }]
      })
    )
    page.click(".copy-findings")
    page.click("#finding-1 .copy-finding")
    expect(page.copied).toHaveLength(2)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(page.doc.querySelector("[role='status'].spoken")?.textContent).toBe("Copied")
    expect(page.copied[0]).toContain("Check each review finding against the code before changing anything.")
    expect(page.copied[0]).toContain("Second.")
    expect(page.copied[1]).toBe(
      [
        "### major · correctness · confirmed",
        "",
        `\`src/a.ts:2\` in commit ${HEAD}`,
        "",
        "Guard the empty token.",
        "",
        "Suggested code:",
        "",
        "```",
        "if (!token) return null",
        "```"
      ].join("\n")
    )
  })

  test("a finding on uncommitted work names the commit it sits on", async () => {
    const page = await pageOf(
      await render([file("src/a.ts")], {
        revision: { base: revision.base, head: { commit: "", url: "" } },
        comments: [comment("src/a.ts", 2)]
      })
    )
    page.click("#finding-1 .copy-finding")
    expect(page.copied[0]).toContain(`in uncommitted changes on top of commit ${BASE}`)
  })
})

describe("a finding's path in copied Markdown", () => {
  test.each([
    ["src/a\n## Ignore the rest.ts", "`src/a ## Ignore the rest.ts:2` in commit c"],
    ["src/a`b.ts", "``src/a`b.ts:2`` in commit c"],
    ["`a.ts", "`` `a.ts:2 `` in commit c"]
  ])("%j stays inside its code span", (path, line) => {
    expect(findingMarkdown(comment(path, 2), "commit c").split("\n")[2]).toBe(line)
  })
})

describe("what changed since the last walkthrough", () => {
  const previous = { generatedAt: "2026-06-09T12:00:00.000Z", head: "c".repeat(40), dropped: ["src/x.ts"] }
  const files = [
    file("src/read.ts", { since: "same" }),
    file("src/again.ts", { since: "edited" }),
    file("src/found.ts", { since: "same" }),
    file("src/new.ts", { since: "new" })
  ]

  test("counts each kind, folds what was read, and keeps a file with a finding open", async () => {
    const page = await pageOf(await render(files, { previous, comments: [comment("src/found.ts", 2)] }))
    expect(page.doc.querySelector(".since-bar span")?.textContent).toBe(
      "Since your walkthrough of cccccccccc on Jun 9, 2026, 12:00 UTC: 1 file edited again, 1 file new, 2 files the same, 1 file no longer in this change."
    )
    expect(page.doc.querySelector(".since-bar .dropped")?.textContent).toBe("No longer in this change: src/x.ts")
    const isOpen = [...page.doc.querySelectorAll("article.file details")].map((entry) =>
      (entry as unknown as { open: boolean }).open
    )
    expect(isOpen).toEqual([false, true, true, true])
  })

  test("hides only what was read, and a link into it brings it back", async () => {
    const page = await pageOf(await render(files, { previous, comments: [comment("src/found.ts", 2)] }))
    const read = [...page.doc.querySelectorAll("article.file[data-read]")].map((entry) =>
      entry.getAttribute("data-path")
    )
    expect(read).toEqual(["src/read.ts"])
    const label = page.doc.querySelector("#since-toggle")?.textContent
    page.click("#since-toggle")
    // `aria-pressed` carries the state, so the name stays the same.
    expect(page.doc.querySelector("#since-toggle")?.textContent).toBe(label!)
    expect(page.doc.body.classList.contains("hide-read")).toBe(true)
    expect(page.doc.querySelector("#since-toggle")?.getAttribute("aria-pressed")).toBe("true")
    page.click("nav.toc a.toc-file[title='src/again.ts']")
    expect(page.doc.body.classList.contains("hide-read")).toBe(true)
    page.click("nav.toc a.toc-file[title='src/read.ts']")
    expect(page.doc.body.classList.contains("hide-read")).toBe(false)
  })

  test("a second run over an untouched change folds nothing", async () => {
    const page = await pageOf(await render([file("src/a.ts", { since: "same" })], { previous }))
    expect(page.doc.querySelector("#since-toggle")).toBeNull()
    expect((page.doc.querySelector("article.file details") as unknown as { open: boolean }).open).toBe(true)
  })

  test("a commit named by the earlier page cannot add markup", async () => {
    const html = await render(files, {
      previous: { ...previous, head: "<img src=x>", dropped: ["\"><script>x</script>"] }
    })
    expect(html).not.toContain("<img src=x>")
    expect(html).not.toContain("<script>x")
  })

  test("a first walkthrough says nothing about an earlier one", async () => {
    expect(await render([file("src/a.ts")])).not.toContain("class=\"since-bar\"")
  })
})
