import { copyFileSync, globSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, posix } from "node:path"
import { deviceHead as sharedDeviceHead, previewHead, fontFamilies, illustrations, layers, Markdown, MarkdownParser, renderView, sheet, typography } from "../../ci/scripts/site/shell.mjs"
import { slugify } from "../../ci/scripts/site/components.mjs"
import { diagrams } from "./diagrams.mjs"
import { agentGuide } from "./agent.mjs"
import { description, lead, prompt, read, title } from "./content.mjs"
import { connectPanel, cover, icons, story } from "./story.mjs"

// Blend chestnut into warm colors only. Cool greens and the pond pass through.
const bark = `<svg aria-hidden="true" width="0" height="0" style="position:absolute"><defs>
  <filter id="chestnut" color-interpolation-filters="sRGB">
    <feColorMatrix values="1.19 0 -.19 0 0  -.23 1 .23 0 0  .04 0 .96 0 0  3 0 -3 0 0"/>
    <feComposite in2="SourceGraphic" operator="in"/>
    <feComposite in2="SourceGraphic" operator="over"/>
  </filter>
</defs></svg>`
const sprout = read("sprout.svg")
const deviceHead = sharedDeviceHead.replace('href="https://smithers.sh/apple-touch-icon.png"', 'href="/apple-touch-icon.png"')
const productRepo = "https://github.com/smithersai/grove"
const link = (h, href, text) => h.a.attr("href", href).children(text)
const card = "https://grovefs.org/og.png"
const cardAlt = "Grove · Give each agent a folder without copying the whole repo."
const here = import.meta.dirname
const docs = join(here, "../docs")

function connectButton(h) {
  return h.button.class("action primary").attr("type", "button").attr("data-connect", "")
    .attr("popovertarget", "connect").children("{{leaf}}", "{{twig}}", h.span.children("Connect agent"), "{{branch-arrow}}")
}

function landing(h) {
  return h.main.class("hero").attr("id", "main").children(
    cover(h, connectButton, lead),
    story(h, connectButton),
    connectPanel(h)
  )
}

async function page(name, summary, view, path = "/") {
  const guide = path !== "/"
  const html = await renderView("Grove", h => h.div.children(
    h.a.class("skip").attr("href", "#main").children("Skip to content"),
    h.header.children(
      h.a.class("logo").attr("href", "/").attr("aria-label", "Grove home").children("{{mark}}", h.b.children("Grove")),
      h.nav.attr("aria-label", "Resources").children(link(h, "/docs/", "Docs"),
        guide ? link(h, productRepo, "GitHub") : h.a.attr("href", productRepo).children("{{star}}", "Star on GitHub"))
    ), view(h)
  ))
  const styles = (guide ? [...layers.guide, "brand.css"] : layers.home)
    .map(name => name === "fonts" ? typography("/fonts") : sheet(name)).join("\n")
  const body = diagrams(icons(illustrations(html
    .replace("{{mark}}", sprout)
    .replace("{{star}}", read("star.svg"))
    .replaceAll("{{leaf}}", read("leaf.svg"))
    .replaceAll("{{twig}}", read("twig.svg"))
    .replaceAll("{{branch-arrow}}", '<svg class="branch-arrow" width="24" height="24" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12H22L15 5M22 12L15 19"/><path fill="currentColor" stroke="none" d="M10 12Q3 11 3 5Q10 6 10 12ZM13 12Q12 19 6 19Q6 13 13 12Z"/></svg>')
    .replace("{{forest}}", bark + '<picture><source media="(max-aspect-ratio: 4/5)" srcset="/art/mobile.webp"><img class="canopy" fetchpriority="high" src="/art/forest.webp" alt=""></picture>'))))
  if (body.includes("{{")) throw new Error("Unresolved picture in " + name)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${deviceHead}
${guide ? "" : '<link rel="alternate" type="text/markdown" title="Grove for coding agents" href="/llms.txt"><meta name="referrer" content="no-referrer">'}
${previewHead(name, summary, "https://grovefs.org" + path, card, cardAlt)}
${fontFamilies.map(family => `<link rel="preload" as="font" type="font/woff2" href="/fonts/${family}.woff2" crossorigin>`).join("\n")}
<link rel="icon" href="/favicon.svg">
${guide ? "" : ["normal", "italic"].map(style => `<link rel="preload" as="font" type="font/woff2" href="/fonts/newsreader-${style}.woff2" crossorigin>`).join("\n")}
<style>${styles}\n${read(guide ? "fs.css" : "forest.css")}
${guide ? "" : read("portal.css")}</style>
</head>
<body class="home fs${guide ? " guide" : " trees"}">
${body}
${guide ? "" : read("portal.html")}
${guide ? "" : "<script>" + ["portal.js", "estimate.js", "connect.js", "shoal.js", "forest.js"].map(read).join("\n").replace('"GROVE_PROMPT"', JSON.stringify(prompt)) + "</script>"}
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
    pages.set(route(file), await page(name + " | Grove docs", description, h => article(h, source, file, guides), route(file)))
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
  mkdirSync(join(out, "app"), { recursive: true })
  writeFileSync(join(out, "app/index.html"), pages.get("/").replace("<head>", '<head><meta name="robots" content="noindex">'))
  for (const asset of ["workspace.mjs", "browser.mjs", "storage.mjs", "controls.mjs", "github.mjs"]) {
    copyFileSync(join(here, asset), join(out, "app", posix.basename(asset)))
  }
  const paint = name => "data:image/svg+xml," + encodeURIComponent(
    read(name + ".svg").replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" '))
  const controls = read("controls.css").replace("{{leaf}}", paint("leaf")).replace("{{twig}}", paint("twig"))
  writeFileSync(join(out, "app/workspace.css"), controls + "\n" + read("workspace.css"))
  mkdirSync(join(out, "components"), { recursive: true })
  const meter = read("portal.html").match(/<details id="storage"[\s\S]*?<\/details>/)[0]
  const fonts = typography("/fonts") + read("forest.css").split(".home.trees")[0]
  writeFileSync(join(out, "components/index.html"), read("components.html")
    .replace("{{fonts}}", fonts).replace("{{portal}}", read("portal.css")).replace("{{meter}}", meter))
  for (const asset of ["components.mjs", "components.css"]) copyFileSync(join(here, asset), join(out, "components", asset))
  copyFileSync(join(here, "grove-local.mjs"), join(out, "grove-local.mjs"))
  copyFileSync(join(here, "compare.py"), join(out, "compare.py"))
  writeFileSync(join(out, "llms.txt"), agentGuide + "\n")
  for (const agent of ["claude", "codex", "cursor"]) {
    const name = agent + ".svg"
    copyFileSync(join(here, "../../../apps/patterns-site/site", name), join(out, name))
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
  for (const file of globSync("*.webp", { cwd: join(here, "art") })) {
    copyFileSync(join(here, "art", file), join(out, "art", file))
  }
  for (const file of ["og.png", "apple-touch-icon.png"]) copyFileSync(join(here, "art", file), join(out, file))
  const icon = sprout.replace('class="product-symbol" aria-hidden="true"', 'color="#fff9df"')
    .replace('viewBox="0 0 40 40"', 'viewBox="-5 -5 50 50"')
  writeFileSync(join(out, "favicon.svg"), icon.replace(/<path/, '<rect x="-5" y="-5" width="50" height="50" rx="12" fill="#083f37"/><path'))
}
