import { copyFileSync, globSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, posix } from "node:path"
import { deviceHead, previewHead, fontFamilies, illustrations, layers, Markdown, MarkdownParser, renderView, sheet, typography } from "../../ci/scripts/site/shell.mjs"
import { slugify } from "../../ci/scripts/site/components.mjs"
import { close, copyLabel, day, description, headline, installs, lead, prompt, promptNote, proof, questions, read, shared, title } from "./content.mjs"
import { cover, draw, icons, story } from "./story.mjs"

const github = "https://github.com/smithersai/sfs"
const link = (h, href, text) => h.a.attr("href", href).children(text)
const card = "https://smithers.sh/brand-assets/smithers-trees.png"
const cardAlt = "Smithers Trees · Give each agent a folder without copying the whole repo."
const here = import.meta.dirname
const docs = join(here, "../docs")

const inline = (h, text) => text.split(/(`[^`]+`)/).filter(Boolean).map(part =>
  part.startsWith("`") ? h.code.children(part.slice(1, -1)) : part)
const gigabytes = megabytes => (megabytes / 1000).toFixed(1) + " GB"

function copyButton(h) {
  return h.button.class("action primary").attr("type", "button").attr("data-copy", "")
    .children("{{copy}}", h.span.attr("aria-live", "polite").children(copyLabel))
}

function comparison(h) {
  const most = Math.max(...proof.rows.map(row => row.megabytes))
  return h.figure.class("proof").attr("aria-labelledby", "proof").children(
    h.h2.attr("id", "proof").children(proof.title),
    h.dl.children(...proof.rows.map(({ label, megabytes }) => h.div.children(
      h.dt.children(label),
      h.dd.children(h.b.children(gigabytes(megabytes)), " ", h.span.children(gigabytes(megabytes / 3) + " each"),
        h.div.class("track").attr("aria-hidden", "true").children(
          h.div.attr("style", "width:" + (megabytes / most * 100).toFixed(2) + "%"))
      )))),
    h.figcaption.children(proof.note, " ", h.strong.children(proof.cost), " ", link(h, proof.source[1], proof.source[0]))
  )
}

function landing(h) {
  return h.main.class("hero").attr("id", "main").children(
    cover(h, copyButton, lead),
    story(h),
    h.section.class("product").attr("id", "product").children(
      h.p.class("date").children("Smithers Trees"),
      h.h2.children(headline),
      h.p.class("lead").children("Run agents side by side. Each can change files, build and test in its own folder. Unchanged files can share space on disk."),
      h.div.class("modes").children(
        h.div.children(h.h3.children("Git worktrees"),
          h.p.children("On macOS and Linux, ", h.code.children("smthrs worktrees"), " shares unchanged files on supported disks. Each branch runs its own install."),
          link(h, "/docs/worktrees/", "Use the worktrees CLI →")),
        h.div.children(h.h3.children("Shared dependencies"),
          h.p.children("On macOS, ", h.code.children("sfs"), " also shares identical dependencies and build output across branches in ", h.code.children("~/s"), "."),
          link(h, "/docs/quickstart/", "Set up sfs →")))),
    h.div.class("evidence").children(
      comparison(h),
      h.div.class("prompt-text").children(
        h.p.attr("id", "prompt-label").children("The install prompt"),
        h.p.class("safety").children(promptNote),
        h.pre.attr("id", "prompt").attr("tabindex", "0").attr("aria-labelledby", "prompt-label").children(prompt))
    ),
    h.section.class("mechanism split top").children(
      h.h2.children(installs.title),
      h.dl.class("facts").children(...installs.rows.map(([name, text]) =>
        h.div.children(h.dt.children(name), h.dd.children(...inline(h, text)))))),
    h.section.class("mechanism split").children(
      h.div.children(h.h2.children(shared.title), h.p.class("lead").children(shared.text)),
      h.div.class("diagram").children("{{modules}}")),
    h.section.class("mechanism split").children(
      h.div.children(h.h2.children(day.title), h.p.class("lead").children(day.text)),
      h.ul.class("terminal").children(...day.lines.map(([command, effect]) =>
        h.li.children(h.code.children(command), h.span.children(effect))))),
    h.section.class("mechanism").children(h.h2.children("Questions"),
      h.dl.class("questions").children(...questions.map(([question, answer]) =>
        h.div.children(h.dt.children(question), h.dd.children(...inline(h, answer)))))),
    h.section.class("mechanism last").children(h.h2.children(close), copyButton(h))
  )
}

async function page(name, summary, view, path = "/") {
  const guide = path !== "/"
  const html = await renderView("SmithersTrees", h => h.div.children(
    h.a.class("skip").attr("href", "#main").children("Skip to content"),
    h.header.children(
      h.a.class("logo").attr("href", "/").attr("aria-label", "Smithers Trees home").children("{{mark}}", h.b.children(guide ? "Trees" : "Smithers")),
      h.nav.attr("aria-label", "Resources").children(...(guide ? [] : [link(h, "#product", "How it works")]),
        link(h, "/docs/", "Docs"),
        guide ? link(h, github, "GitHub") : h.a.attr("href", github).children("GitHub", draw(h, "external")))
    ), view(h)
  ))
  const styles = (guide ? [...layers.guide, "brand.css"] : layers.home)
    .map(name => name === "fonts" ? typography("/fonts") : sheet(name)).join("\n")
  const body = icons(illustrations(html.replace("{{modules}}", () => read("modules.svg"))
    .replace("{{forest}}", '<picture><source media="(max-aspect-ratio: 4/5)" srcset="/art/mobile.webp"><img class="canopy" fetchpriority="high" src="/art/forest.webp" alt=""></picture>')))
  if (body.includes("{{")) throw new Error("Unresolved picture in " + name)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${deviceHead}
${previewHead(name, summary, "https://trees.smithers.sh" + path, card, cardAlt)}
${fontFamilies.map(family => `<link rel="preload" as="font" type="font/woff2" href="/fonts/${family}.woff2" crossorigin>`).join("\n")}
<link rel="icon" href="/favicon.svg">
${guide ? "" : ["normal", "italic"].map(style => `<link rel="preload" as="font" type="font/woff2" href="/fonts/newsreader-${style}.woff2" crossorigin>`).join("\n")}
<style>${styles}\n${read("fs.css")}
${guide ? "" : read("forest.css")}</style>
</head>
<body class="home fs${guide ? " guide" : " trees"}">
${body}
${guide ? "" : "<script>" + read("copy.js") + "\n" + read("forest.js") + "</script>"}
</body>
</html>\n`
}

const route = file => "/docs/" + file.replace(/(?:^|\/)README\.md$/, "").replace(/\.md$/, "").replace(/(.+)/, "$1/")
function codeBlock(h, { language, value }) {
  const kind = language.value ?? "text"
  const tree = value.includes("├──")
  // Keep paths and options intact when wrapping terminal output.
  const words = line => line.split(/(\S*[-/]\S*)/).map((part, i) => i % 2 ? h.span.class("word").children(part) : part)
  if (tree || kind === "sh") {
    const lines = value.split("\n").flatMap((line, i) =>
      [i ? "\n" : "", h.span.class(line.startsWith("#") ? "line comment" : "line").children(...words(line))])
    return h.pre.class(tree ? "text tree" : kind).children(h.code.children(...lines))
  }
  return h.pre.class(kind).children(h.code.children(...words(value)))
}

function article(h, source, file, guides) {
  const document = MarkdownParser.parseMarkdown(source)
  const plain = nodes => nodes.map(node => node.value ?? plain(node.content ?? [])).join("")
  const ids = new Set()
  const pages = guides.map(([path, label]) => path === file
    ? h.a.attr("href", route(path)).attr("aria-current", "page").children(label) : link(h, route(path), label))
  return h.main.class("reader").attr("id", "main").children(
    h.nav.class("outline").attr("aria-label", "Docs").children(...pages),
    h.article.class("docs").children(
      h.details.class("jump").children(h.summary.children("Docs"), ...pages),
      Markdown.view(h, document, { views: {
        CodeBlock: codeBlock,
        // Keep a command or path together when it fits. Plain words flow with punctuation.
        InlineCode: (h, { value }) => /[\s/-]/.test(value) ? h.code.class("command").children(value) : h.code.children(value),
        Table: (h, table, header, rows) => h.div.class("table-wrap").children(Markdown.defaultViews.Table(h, table, header, rows)),
        Heading: (h, { level, content }, children) => {
          const slug = slugify(plain(content))
          let id = slug
          for (let i = 1; ids.has(id); ++i) id = slug + "-" + i
          ids.add(id)
          return h["h" + level].attr("id", id).children(children)
        },
        Link: (h, { url }, children) => {
          const [path, hash] = url.split("#")
          const href = path.endsWith(".md") && !path.includes(":")
            ? route(posix.join(posix.dirname(file), path)) + (hash ? "#" + hash : "") : url
          return link(h, href, children)
        }
      } })
    )
  )
}

export async function build() {
  const pages = new Map()
  pages.set("/", await page(title, description, landing))
  const files = globSync("**/*.md", { cwd: docs }).sort()
  const labels = new Map([...read("../docs/README.md").matchAll(/\[([^\]]+)\]\(([^):]+\.md)\)/g)].map(([, label, path]) => [path, label]))
  const guides = [...new Set(["README.md", ...labels.keys(), ...files])].filter(file => files.includes(file))
    .map(file => [file, file === "README.md" ? "Overview" : labels.get(file) ?? file])
  for (const [file] of guides) {
    const source = read("../docs/" + file)
    const name = source.match(/^# (.+)/m)?.[1] ?? "Docs"
    pages.set(route(file), await page(name + " | Smithers Trees docs", description, h => article(h, source, file, guides), route(file)))
  }
  return pages
}

if (import.meta.main) {
  const pages = await build()
  const out = join(here, "dist")
  rmSync(out, { recursive: true, force: true })
  for (const [path, html] of pages) {
    const file = join(out, path, "index.html")
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, html)
  }
  mkdirSync(join(out, "fonts"), { recursive: true })
  for (const family of fontFamilies) {
    const font = "fonts/" + family + ".woff2"
    copyFileSync(join(here, "../../ci/scripts/site", font), join(out, font))
  }
  const type = join(here, "../../../apps/factory-site/fonts")
  for (const style of ["normal", "italic"]) {
    copyFileSync(join(type, "newsreader-latin-standard-" + style + ".woff2"), join(out, "fonts/newsreader-" + style + ".woff2"))
  }
  copyFileSync(join(type, "OFL.txt"), join(out, "fonts/newsreader-OFL.txt"))
  mkdirSync(join(out, "art"), { recursive: true })
  for (const file of globSync("*.{webp,mp3}", { cwd: join(here, "art") })) {
    copyFileSync(join(here, "art", file), join(out, "art", file))
  }
  writeFileSync(join(out, "favicon.svg"), read("../../../apps/site/public/favicon.svg"))
}
