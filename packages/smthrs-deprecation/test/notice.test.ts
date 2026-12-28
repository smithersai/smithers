import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { fences, notice } from "./golden.ts"

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8")

describe("the notice this package throws", () => {
  it("is the frozen four-line text, not a message that merely mentions the parts", async () => {
    const failure = await import("../src/index.ts").then(
      () => undefined,
      (error: unknown) => error as Error
    )

    expect(failure).toBeInstanceOf(Error)
    expect(failure?.message).toBe(notice)
  })

  it("is quoted verbatim by the README npm publishes", () => {
    expect(fences(read("../README.md"))[0]).toBe(notice)
  })

  it("is quoted verbatim by the package-owned documentation fragment", () => {
    expect(fences(read("../docs/notice.md"))[0]).toBe(notice)
  })
})

describe("what the published docs say about installing 1.0", () => {
  // The README npm publishes said "Not on npm yet" through rc.5, while
  // `smthrs@next` and `@smthrs/cli@next` were installable (#3845). The
  // manifest's publish tag is the fact; every published page follows it.
  const pages = [
    "../README.md",
    "../docs/README.md",
    "../docs/notice.md",
    "../docs/replacements.md",
    "../docs/troubleshooting.md"
  ]
  const manifest = JSON.parse(read("../package.json")) as {
    bin: Record<string, string>
    publishConfig: { tag: string }
  }
  const tag = manifest.publishConfig.tag

  it("documents both commands retained by the unscoped package", () => {
    for (const page of ["../README.md", "../docs/replacements.md"]) {
      const row = read(page).split("\n").find((line) => line.startsWith("| The CLI implementation"))
      const commands = row?.split("`smthrs` still ships both ")[1]
      for (const name of Object.keys(manifest.bin)) expect(commands, page).toContain(`\`${name}\``)
    }
  })

  it("documents Node, Bun and native executables as TUI alternatives", () => {
    const introduction = read("../README.md").split(/\r?\n\r?\n/).find((paragraph) =>
      paragraph.includes(`npx smthrs@${tag} tui`)
    )

    expect(introduction).toContain("Node 26.4 or later")
    expect(introduction).toContain("[Bun](https://bun.sh)")
    expect(introduction).toContain("native TUI executable")
    expect(introduction).not.toMatch(/requires \[Bun\]/)
  })

  it("links to documentation from GitHub and npm without assuming a site root", () => {
    for (const page of pages) {
      expect(read(page), page).not.toMatch(/\]\(\//)
    }
  })

  it("names the same host database options in both replacement tables", () => {
    for (const page of ["../README.md", "../docs/replacements.md"]) {
      const row = read(page).split("\n").find((line) => line.startsWith("| Backend selection"))
      expect(row, page).toContain("The host selects SQLite or PostgreSQL.")
    }
  })

  it("never tells a reader the packages are missing from npm", () => {
    for (const page of pages) {
      expect(read(page), page).not.toMatch(/not on npm|not (?:yet )?published|installable notice yet/i)
    }
  })

  it.each(["\n", "\r\n"])("documents the published notice and commands with %j line endings", (eol) => {
    expect(tag).toBe("next")
    const plan = `npx smthrs@${tag} migrate`
    const install = `npm install @smthrs/flows@${tag} @smthrs/cli@${tag}`
    expect(notice).toContain(plan)
    expect(notice).toContain(install)
    for (const page of ["../README.md", "../docs/README.md"]) {
      const text = read(page).replace(/\r?\n/g, eol)
      expect(fences(text)[0], page).toBe(notice)
      expect(text.split(/\r?\n/), page).toContain(plan)
      expect(text, page).toContain(`${plan} --apply --seat provider:model`)
      expect(text, page).toContain(install)
    }
  })
})
