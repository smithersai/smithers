import { copyFileSync, globSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, posix } from "node:path"
import { fontFamilies, illustrations, layers, Markdown, MarkdownParser, renderView, sheet, typography } from "../../ci/scripts/site/shell.mjs"
import { slugify } from "../../ci/scripts/site/components.mjs"
import { close, copyLabel, day, description, headline, installs, lead, prompt, promptNote, proof, questions, read, shared, title } from "./content.mjs"

const github = "https://github.com/smithersai/sfs"
const link = (h, href, text) => h.a.attr("href", href).children(text)
const escape = s => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")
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
    h.div.class("pitch").children(
      h.h1.children(h.em.children(headline[0]), " ", h.span.children(headline[1])),
      h.p.class("lead").children(lead),
      h.div.class("local-actions").children(copyButton(h)),
      h.p.class("safety").children(promptNote)
    ),
    h.div.class("evidence").children(
      comparison(h),
      h.div.class("prompt-text").children(
        h.p.attr("id", "prompt-label").children("The prompt"),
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

async function page(name, summary, view, surface = "home") {
  const html = await renderView("SmithersFS", h => h.div.children(
    h.a.class("skip").attr("href", "#main").children("Skip to content"),
    h.header.children(
      h.a.class("logo").attr("href", "/").attr("aria-label", "Smithers FS home").children("{{mark}}", h.b.children("FS")),
      h.nav.attr("aria-label", "Resources").children(link(h, "/docs/", "Docs"), link(h, github, "GitHub"))
    ), view(h)
  ))
  const guide = surface === "guide"
  const styles = (guide ? [...layers.guide, "brand.css"] : layers.home)
    .map(name => name === "fonts" ? typography("/fonts") : sheet(name)).join("\n")
  const body = illustrations(html.replace("{{modules}}", () => read("modules.svg")))
  if (body.includes("{{")) throw new Error("Unresolved picture in " + name)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="description" content="${escape(summary)}">
${fontFamilies.map(family => `<link rel="preload" as="font" type="font/woff2" href="/fonts/${family}.woff2" crossorigin>`).join("\n")}
<link rel="icon" href="/favicon.svg">
<title>${escape(name)}</title>
<style>${styles}\n${read("fs.css")}</style>
</head>
<body class="home fs${guide ? " guide" : ""}">
${body}
${guide ? "" : "<script>" + read("copy.js") + "</script>"}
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
    pages.set(route(file), await page(name + " | Smithers FS docs", description, h => article(h, source, file, guides), "guide"))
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
  writeFileSync(join(out, "favicon.svg"), read("../../../apps/site/public/favicon.svg"))
}
