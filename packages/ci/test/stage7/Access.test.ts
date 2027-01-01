/**
 * P35 `access`: the public ci.smithers.sh screens are audited as built. The site is generated fresh from
 * `scripts/site/build.mjs` into a temporary directory and read as markup, as CSS and, when a Chromium is available, in
 * a real browser at 320, 720 (1440 at 200% zoom), 768 and 1440 CSS px in both color schemes with reduced motion.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { extname, join, normalize, sep } from "node:path"
import type { Browser, BrowserContext, Page } from "playwright"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { tokens } from "../../scripts/site/theme.ts"
import { theme as reportTheme } from "../../src/report/Theme.ts"

/** The generator's public surface, as `scripts/site/build.mjs` exports it. */
interface SiteBuild {
  readonly build: () => Promise<ReadonlyMap<string, string>>
  readonly writeSite: (out: string, pages: ReadonlyMap<string, string>) => void
}
interface SiteContent {
  readonly shapes: Readonly<Record<string, string>>
}

const siteDirectory = new URL("../../scripts/site/", import.meta.url)
const buildModule = new URL("build.mjs", siteDirectory).href
const contentModule = new URL("content.mjs", siteDirectory).href
const site: SiteBuild = await import(buildModule)
const content: SiteContent = await import(contentModule)

const pages = await site.build()
const names = [...pages.keys()].sort()
const page = (name: string): string => {
  const html = pages.get(name)
  if (html === undefined) throw new Error("the site has no " + name)
  return html
}

// ---------------------------------------------------------------------------------------------------------------
// A small HTML reader for the generator's well-formed output.

interface Tag {
  readonly tag: string
  readonly attrs: ReadonlyMap<string, string>
  readonly children: Array<Tag | string>
  readonly parent: Tag | undefined
}

const voids = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr"
])
const rawText = new Set(["script", "style", "textarea"])
const entity = (text: string): string =>
  text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, code: string) => {
    const lower = code.toLowerCase()
    if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16))
    if (lower.startsWith("#")) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10))
    return ({ amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" } as Record<string, string>)[lower] ??
      ""
  })

function parseHtml(html: string): Tag {
  const root: Tag = { tag: "#root", attrs: new Map(), children: [], parent: undefined }
  let current = root
  const token =
    /<!--[^]*?-->|<![^>]*>|<\/([a-z][\w:-]*)\s*>|<([a-z][\w:-]*)((?:\s+[^\s"'=<>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|[^<]+|</giy
  let match: RegExpExecArray | null
  while ((match = token.exec(html)) !== null) {
    const [whole, closing, opening, attributes, selfClosing] = match
    if (whole.startsWith("<!")) continue
    if (closing !== undefined) {
      const tag = closing.toLowerCase()
      let open: Tag | undefined = current
      while (open !== undefined && open.tag !== tag) open = open.parent
      if (open?.parent !== undefined) current = open.parent
      continue
    }
    if (opening === undefined) {
      current.children.push(entity(whole))
      continue
    }
    const tag = opening.toLowerCase()
    const attrs = new Map<string, string>()
    for (
      const [, name, double, single, bare] of (attributes ?? "").matchAll(
        /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
      )
    ) {
      if (name !== undefined) attrs.set(name.toLowerCase(), entity(double ?? single ?? bare ?? ""))
    }
    const element: Tag = { tag, attrs, children: [], parent: current }
    current.children.push(element)
    if (rawText.has(tag)) {
      const end = html.toLowerCase().indexOf("</" + tag, token.lastIndex)
      const stop = end < 0 ? html.length : end
      element.children.push(html.slice(token.lastIndex, stop))
      token.lastIndex = stop
      continue
    }
    if (!voids.has(tag) && selfClosing !== "/") current = element
  }
  return root
}

function* descendants(node: Tag): Generator<Tag> {
  for (const child of node.children) {
    if (typeof child === "string") continue
    yield child
    yield* descendants(child)
  }
}
const ancestors = function*(node: Tag): Generator<Tag> {
  for (let up = node.parent; up !== undefined; up = up.parent) yield up
}
const within = (node: Tag, tag: string): boolean => [...ancestors(node)].some((up) => up.tag === tag)
const hiddenFromTree = (node: Tag): boolean =>
  [node, ...ancestors(node)].some((up) => up.attrs.get("aria-hidden") === "true")

/** Text a screen reader reads for `node`: aria-hidden subtrees dropped, images read by their alt text. */
function spoken(node: Tag): string {
  return node.children.map((child) => {
    if (typeof child === "string") return child
    if (child.attrs.get("aria-hidden") === "true" || rawText.has(child.tag) || child.tag === "template") return ""
    if (child.tag === "img") return child.attrs.get("alt") ?? ""
    return child.attrs.get("aria-label") ?? spoken(child)
  }).join("")
}
const squash = (text: string): string => text.replace(/\s+/g, " ").trim()

interface Markup {
  readonly name: string
  readonly root: Tag
  readonly elements: ReadonlyArray<Tag>
  readonly byId: ReadonlyMap<string, ReadonlyArray<Tag>>
}
const documents: ReadonlyArray<Markup> = names.map((name) => {
  const root = parseHtml(page(name))
  const elements = [...descendants(root)]
  const byId = new Map<string, Array<Tag>>()
  for (const element of elements) {
    const id = element.attrs.get("id")
    if (id !== undefined) byId.set(id, [...(byId.get(id) ?? []), element])
  }
  return { name, root, elements, byId }
})

/** The accessible name of an interactive element, without the tooltip (`title`) fallback. */
function accessibleName(document: Markup, element: Tag): string {
  const labelledBy = element.attrs.get("aria-labelledby")
  if (labelledBy !== undefined) {
    return squash(labelledBy.split(/\s+/).map((id) => (document.byId.get(id) ?? []).map(spoken).join(" ")).join(" "))
  }
  const label = element.attrs.get("aria-label")
  if (label !== undefined && squash(label) !== "") return squash(label)
  if (element.tag === "img") return squash(element.attrs.get("alt") ?? "")
  if (["input", "select", "textarea"].includes(element.tag)) {
    const id = element.attrs.get("id")
    const explicit = id === undefined ?
      [] :
      document.elements.filter((candidate) => candidate.tag === "label" && candidate.attrs.get("for") === id)
    const wrapping = [...ancestors(element)].filter((up) => up.tag === "label")
    return squash([...explicit, ...wrapping].map(spoken).join(" "))
  }
  return squash(spoken(element))
}

// ---------------------------------------------------------------------------------------------------------------
// CSS: declarations with the at-rules and selectors that enclose them, and the palette they define.

interface Declaration {
  readonly property: string
  readonly value: string
  readonly context: ReadonlyArray<string>
}

function declarations(css: string): Array<Declaration> {
  const out: Array<Declaration> = []
  const stack: Array<string> = []
  let buffer = ""
  const flush = () => {
    const colon = buffer.indexOf(":")
    if (stack.length > 0 && colon > 0) {
      out.push({
        property: buffer.slice(0, colon).trim().toLowerCase(),
        value: buffer.slice(colon + 1).trim(),
        context: [...stack]
      })
    }
    buffer = ""
  }
  for (const char of css.replace(/\/\*[^]*?\*\//g, "")) {
    if (char === "{") {
      stack.push(squash(buffer))
      buffer = ""
    } else if (char === "}") {
      flush()
      stack.pop()
    } else if (char === ";") flush()
    else buffer += char
  }
  return out
}

/** Every stylesheet a page ships: its `<style>` elements and the styles its scripts attach to shadow roots. */
const stylesheets = (html: string): Array<string> =>
  [...html.matchAll(/<style\b[^>]*>([^]*?)<\/style>/g)].map(([, css]) => css ?? "")

interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}
type Palette = ReadonlyMap<string, string>

const splitTop = (text: string): Array<string> => {
  const parts: Array<string> = []
  let depth = 0
  let part = ""
  for (const char of text) {
    if (char === "(") depth++
    if (char === ")") depth--
    if (char === "," && depth === 0) {
      parts.push(part.trim())
      part = ""
    } else part += char
  }
  return [...parts, part.trim()]
}

/** Resolves a CSS color (hex, rgb(), var() and `color-mix(in srgb, …)`) against `palette`. Unknown forms throw. */
function color(value: string, palette: Palette, depth = 0): Rgba {
  if (depth > 20) throw new Error("color reference cycle at " + value)
  const text = value.trim().toLowerCase()
  const variable = text.match(/^var\(\s*(--[\w-]+)\s*(?:,([^]*))?\)$/)
  if (variable !== null) {
    const [, name = "", fallback] = variable
    const next = palette.get(name) ?? fallback
    if (next === undefined) throw new Error("undefined color token " + name)
    return color(next, palette, depth + 1)
  }
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 }
  const hex = text.match(/^#([\da-f]{3,8})$/)
  if (hex !== null) {
    const digits = hex[1] ?? ""
    const full = digits.length <= 4 ? [...digits].map((d) => d + d).join("") : digits
    const byte = (i: number) => Number.parseInt(full.slice(i, i + 2), 16)
    return { r: byte(0), g: byte(2), b: byte(4), a: full.length === 8 ? byte(6) / 255 : 1 }
  }
  const rgb = text.match(/^rgba?\(([^)]*)\)$/)
  if (rgb !== null) {
    const [r = 0, g = 0, b = 0, a = 1] = (rgb[1] ?? "").split(/[\s,/]+/).filter(Boolean).map((part) =>
      part.endsWith("%") ? Number.parseFloat(part) / 100 : Number(part)
    )
    return { r, g, b, a }
  }
  const mix = text.match(/^color-mix\(\s*in srgb\s*,([^]*)\)$/)
  if (mix !== null) {
    const parts = splitTop(mix[1] ?? "").map((part) => {
      const weighted = part.match(/^([^]*?)\s+([\d.]+)%$/)
      return weighted === null
        ? { color: color(part, palette, depth + 1), weight: undefined }
        : { color: color(weighted[1] ?? "", palette, depth + 1), weight: Number(weighted[2]) / 100 }
    })
    const [first, second] = parts
    if (parts.length !== 2 || first === undefined || second === undefined) throw new Error("unsupported " + value)
    const p = first.weight ?? (second.weight === undefined ? 0.5 : 1 - second.weight)
    const q = second.weight ?? 1 - p
    const a = first.color.a * p + second.color.a * q
    const channel = (key: "r" | "g" | "b") =>
      a === 0 ? 0 : (first.color[key] * first.color.a * p + second.color[key] * second.color.a * q) / a
    return { r: channel("r"), g: channel("g"), b: channel("b"), a: Math.min(1, a) }
  }
  throw new Error("unsupported color " + value)
}

const over = (top: Rgba, bottom: Rgba): Rgba => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1
})
/** WCAG 2 relative luminance of an sRGB color. */
const luminance = ({ r, g, b }: Rgba): number => {
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}
/** WCAG 2 contrast ratio of `foreground` over an opaque `background`. */
const contrast = (foreground: Rgba, background: Rgba): number => {
  const a = luminance(over(foreground, background))
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** The light and dark palettes a stylesheet declares: light on the scope, dark in the dark color-scheme query. */
function palettes(css: string): { readonly light: Palette; readonly dark: Palette } {
  const light = new Map<string, string>()
  const dark = new Map<string, string>()
  for (const { property, value, context } of declarations(css)) {
    if (!property.startsWith("--")) continue
    const inDark = context.some((rule) => /prefers-color-scheme:\s*dark/.test(rule))
    if (!inDark) light.set(property, value)
    dark.set(property, value)
  }
  return { light, dark }
}

// ---------------------------------------------------------------------------------------------------------------
// The real browser, when one is installed.
// See packages/repo-targets/contracts/test-pins.md for the eight browser checks and how to run them.

const canary = "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH ?? (existsSync(canary) ? canary : undefined)
const browserFound = executablePath !== undefined && existsSync(executablePath)
const widths = [320, 720, 768, 1440] as const
const schemes = ["light", "dark"] as const

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".md": "text/markdown; charset=utf-8"
}

describe("P35 access: ci.smithers.sh as built", () => {
  let out = ""
  let server: Server | undefined
  let origin = ""
  let browser: Browser | undefined
  const external: Array<string> = []

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "p35-access-"))
    site.writeSite(out, pages)
    server = createServer((request, response) => {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname)
      const relative = path === "/" ? "index.html" : path.slice(1)
      const candidates = [relative, relative + ".html"].map((file) => normalize(join(out, file)))
      const file = candidates.find((candidate) =>
        candidate.startsWith(out + sep) && existsSync(candidate) && statSync(candidate).isFile()
      )
      if (file === undefined) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" })
      response.end(readFileSync(file))
    })
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (address === null || typeof address === "string") throw new Error("no local address")
    origin = "http://127.0.0.1:" + address.port
    if (browserFound && executablePath !== undefined) {
      const { chromium } = await import("playwright")
      browser = await chromium.launch({ executablePath })
    }
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
    await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())))
    if (out !== "") rmSync(out, { recursive: true, force: true })
  })

  const open = async (options: {
    readonly colorScheme?: "light" | "dark"
    readonly reducedMotion?: "reduce" | "no-preference"
    readonly width?: number
  } = {}): Promise<{ context: BrowserContext; tab: Page }> => {
    if (browser === undefined) throw new Error("no browser")
    const context = await browser.newContext({
      colorScheme: options.colorScheme ?? "light",
      reducedMotion: options.reducedMotion ?? "reduce",
      viewport: { width: options.width ?? 1440, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"]
    })
    await context.route("**/*", (route) => {
      const url = route.request().url()
      if (url.startsWith(origin + "/") || url.startsWith("data:")) return route.continue()
      external.push(url)
      return route.abort()
    })
    return { context, tab: await context.newPage() }
  }
  const visit = async (tab: Page, name: string) => {
    const response = await tab.goto(origin + "/" + name, { waitUntil: "load" })
    expect(response?.status(), name).toBe(200)
  }

  // -------------------------------------------------------------------------------------------------------------
  // Markup

  it("P35 builds every public screen fresh, and each ships the shared palette and focus ring", () => {
    expect(names.length).toBeGreaterThanOrEqual(30)
    for (const name of ["index.html", "docs.html", "contact.html", "invite.html", "pricing.html", "playground.html"]) {
      expect(names, name).toContain(name)
    }
    for (const name of names) {
      const css = stylesheets(page(name)).join("\n")
      expect(css.includes(tokens.trim()), name).toBe(true)
      expect(css, name).toMatch(/:focus-visible\s*\{\s*outline:\s*3px solid var\(--focus\)/)
    }
  })

  it("P35 every screen has one main landmark, one banner, at most one footer and labelled navigation", () => {
    let navs = 0
    for (const { name, elements } of documents) {
      const count = (tag: string) => elements.filter((element) => element.tag === tag && !within(element, "svg")).length
      expect(count("main"), name).toBe(1)
      const banners = elements.filter((element) =>
        element.tag === "header" && !["main", "article", "section", "aside", "nav"].some((tag) => within(element, tag))
      )
      expect(banners.length, name).toBe(1)
      expect(count("footer"), name).toBeLessThanOrEqual(1)
      const nav = elements.filter((element) => element.tag === "nav")
      expect(nav.length, name).toBeGreaterThanOrEqual(1)
      if (nav.length > 1) {
        for (const each of nav) {
          expect(each.attrs.get("aria-label") ?? each.attrs.get("aria-labelledby"), name).toBeTruthy()
        }
      }
      navs += nav.length
      const html = elements.find((element) => element.tag === "html")
      expect(html?.attrs.get("lang"), name).toBe("en")
      const title = elements.find((element) => element.tag === "title" && !within(element, "svg"))
      expect(title === undefined ? "" : squash(spoken(title)), name).toMatch(/\S/)
    }
    expect(navs).toBeGreaterThan(names.length)
  })

  it("P35 every screen has exactly one h1 and never skips a heading level", () => {
    let headings = 0
    for (const { name, elements } of documents) {
      const levels = elements.filter((element) =>
        /^h[1-6]$/.test(element.tag) && !within(element, "svg") && !within(element, "template")
      )
        .map((element) => ({ level: Number(element.tag[1]), text: squash(spoken(element)) }))
      expect(levels.filter(({ level }) => level === 1).length, name).toBe(1)
      let previous = 1
      for (const { level, text } of levels) {
        expect(text, name + " has an empty h" + level).not.toBe("")
        expect(level, name + " jumps to h" + level + " at “" + text + "”").toBeLessThanOrEqual(previous + 1)
        previous = level
      }
      headings += levels.length
    }
    expect(headings).toBeGreaterThan(names.length * 2)
  })

  it("P35 no positive tabindex, and every link, button, field and frame has an accessible name", () => {
    let controls = 0
    for (const document of documents) {
      for (const element of document.elements) {
        const tabindex = element.attrs.get("tabindex")
        if (tabindex !== undefined) expect(Number(tabindex), document.name + " " + element.tag).toBeLessThanOrEqual(0)
        if (within(element, "template")) continue
        const interactive = (element.tag === "a" && element.attrs.has("href")) || element.tag === "button" ||
          element.tag === "summary" || element.tag === "select" || element.tag === "textarea" ||
          (element.tag === "input" && element.attrs.get("type") !== "hidden") || tabindex === "0"
        if (interactive && !hiddenFromTree(element)) {
          controls++
          const name = accessibleName(document, element)
          expect(name, document.name + " <" + element.tag + " " + [...element.attrs.keys()].join(" ") + ">").not.toBe(
            ""
          )
        }
        if (element.tag === "iframe") expect(element.attrs.get("title"), document.name).toBeTruthy()
      }
    }
    expect(controls).toBeGreaterThan(names.length * 5)
  })

  it("P35 every image has a text alternative or is marked decorative beside its name", () => {
    let images = 0
    for (const document of documents) {
      for (const element of document.elements) {
        if (element.tag === "img") {
          images++
          expect(element.attrs.has("alt"), document.name + " img without alt").toBe(true)
          if (element.attrs.get("alt") === "") {
            // A decorative image sits in an element that names it: its own label, or visible text beside it.
            const named = [...ancestors(element)].slice(0, 2).some((up) =>
              accessibleName(document, up) !== "" && !hiddenFromTree(up)
            )
            expect(named, document.name + " decorative image with no name beside it").toBe(true)
          }
        }
        if (element.attrs.get("role") === "img") {
          images++
          expect(accessibleName(document, element), document.name + " role=img without a name").not.toBe("")
        }
        if (element.tag === "svg" && !hiddenFromTree(element) && !within(element, "svg")) {
          images++
          const titled = element.children.some((child) => typeof child !== "string" && child.tag === "title")
          const labelled = element.attrs.has("aria-label") || element.attrs.has("aria-labelledby")
          expect(titled || labelled, document.name + " <svg> with no accessible name").toBe(true)
        }
      }
    }
    expect(images).toBeGreaterThan(50)
  })

  it("P35 ids are unique and every ARIA, label and in-page reference resolves; tabs and live regions are wired", () => {
    let references = 0
    let live = 0
    for (const document of documents) {
      for (const [id, holders] of document.byId) {
        expect(holders.length, document.name + " duplicates id " + id).toBe(1)
      }
      for (const element of document.elements) {
        for (
          const attribute of [
            "aria-controls",
            "aria-labelledby",
            "aria-describedby",
            "aria-owns",
            "for",
            "data-copy-target"
          ]
        ) {
          const value = element.attrs.get(attribute)
          if (value === undefined || (attribute === "for" && element.tag !== "label")) continue
          for (const id of value.split(/\s+/)) {
            references++
            expect(document.byId.has(id), document.name + " " + attribute + "=" + id).toBe(true)
          }
        }
        // The playground's `#name` links are hash routes to its components, not fragments (playground.browser.mjs).
        const href = element.tag === "a" && document.name !== "playground.html" ? element.attrs.get("href") : undefined
        if (href !== undefined && href.startsWith("#") && href.length > 1) {
          references++
          expect(document.byId.has(decodeURIComponent(href.slice(1))), document.name + " href=" + href).toBe(true)
        }
        const role = element.attrs.get("role")
        if (role === "tab") {
          expect([...ancestors(element)].some((up) => up.attrs.get("role") === "tablist"), document.name).toBe(true)
          const panel = document.byId.get(element.attrs.get("aria-controls") ?? "")?.[0]
          expect(panel?.attrs.get("role"), document.name + " tab without a tabpanel").toBe("tabpanel")
        }
        if (role === "tabpanel") {
          const tab = document.byId.get(element.attrs.get("aria-labelledby") ?? "")?.[0]
          expect(tab?.attrs.get("role"), document.name + " tabpanel not labelled by its tab").toBe("tab")
        }
        const politeness = element.attrs.get("aria-live")
        if (politeness !== undefined) {
          expect(["polite", "assertive", "off"], document.name).toContain(politeness)
          live++
        }
        if (role === "status" || role === "alert") live++
      }
    }
    expect(references).toBeGreaterThan(names.length)
    expect(live).toBeGreaterThan(names.length)
  })

  it("P35 every status marker pairs a distinct shape with text, and UNRUN is never color-only", () => {
    const glyphs = Object.values(content.shapes)
    expect(new Set(glyphs).size, "each status has its own shape").toBe(glyphs.length)
    const home = documents.find((document) => document.name === "index.html")
    if (home === undefined) throw new Error("no homepage")
    const markers = home.elements.filter((element) => (element.attrs.get("class") ?? "").split(" ")[0] === "shape")
    const statuses = new Set<string>()
    for (const marker of markers) {
      const status = (marker.attrs.get("class") ?? "").split(" ")[1] ?? ""
      statuses.add(status)
      expect(squash(spoken({ ...marker, attrs: new Map() })), "shape glyph for " + status).toBe(content.shapes[status])
      expect(marker.attrs.get("aria-hidden"), "the glyph is not read twice").toBe("true")
      const label = marker.parent === undefined ? "" : squash(spoken(marker.parent))
      expect(label, "text beside the " + status + " shape").not.toBe("")
    }
    expect([...statuses].sort()).toEqual(Object.keys(content.shapes).sort())
    const unrun = home.elements.filter((element) =>
      ["li"].includes(element.tag) && (element.attrs.get("class") ?? "").split(" ").includes("unrun")
    )
    expect(unrun.length).toBeGreaterThanOrEqual(3)
    const revisions = unrun.filter((element) => element.parent?.attrs.get("class") === "revisions")
    expect(revisions.length).toBe(3)
    for (const revision of revisions) expect(squash(spoken(revision))).toMatch(/UNRUN$/)
    // The dashed border is the second non-color cue for UNRUN in every list that marks it.
    const css = stylesheets(page("index.html")).join("\n")
    expect(css).toMatch(/\.revisions li\.unrun \{ border-style: dashed/)
    expect(css).toMatch(/\.steps li\.unrun \{ border-style: dashed/)
  })

  it("P35 UNRUN and every pass or fail state is never tooltip-only", () => {
    const status = /\b(unrun|passed|failed|blocked|pending|skipped|reused|safe head|unsafe head)\b/i
    let visibleUnrun = 0
    let titled = 0
    let statusTitles = 0
    for (const document of documents) {
      visibleUnrun += (squash(spoken(document.root)).match(/\bUNRUN\b/g) ?? []).length
      for (const element of document.elements) {
        const title = element.attrs.get("title")
        if (title === undefined) continue
        titled++
        const said = accessibleName(document, element)
        expect(/\bunrun\b/i.test(title) && !/\bUNRUN\b/i.test(said), document.name + " tooltip-only UNRUN").toBe(false)
        if (!status.test(title)) continue
        // A tooltip that states a status says nothing the element's name or text does not.
        statusTitles++
        expect(said, document.name + " title=" + title).toBe(squash(title))
      }
    }
    expect(visibleUnrun).toBeGreaterThanOrEqual(5)
    expect(titled).toBeGreaterThan(20)
    expect(statusTitles).toBeGreaterThan(10)
    // The benchmark schedule marks each failed job with a glyph and states the failure in text, not red alone.
    const benchmarks = documents.find((document) => document.name === "docs/about/benchmarks.html")
    if (benchmarks === undefined) throw new Error("no benchmarks page")
    const jobs = benchmarks.elements.filter((element) => (element.attrs.get("class") ?? "").split(" ").includes("job"))
    const failed = jobs.filter((job) => (job.attrs.get("class") ?? "").includes("broken"))
    expect(jobs.length).toBeGreaterThan(10)
    expect(failed.length).toBeGreaterThanOrEqual(2)
    for (const job of jobs) {
      const broken = failed.includes(job)
      expect(job.attrs.get("aria-label")).toMatch(broken ? / · Failed · / : / · Passed · /)
      expect(squash(spoken({ ...job, attrs: new Map() }))).toBe(broken ? "×" : "")
    }
    expect(squash(spoken(benchmarks.root))).toMatch(/× Failed at \d+:\d\d/)
  })

  it("P35 all motion is gated behind prefers-reduced-motion: no-preference", () => {
    let motion = 0
    for (const name of names) {
      for (const css of stylesheets(page(name))) {
        for (const { property, value, context } of declarations(css)) {
          const moving = (["animation", "animation-name", "transition", "transition-property"].includes(property) &&
            !/^(none|0s)\b/.test(value)) || (property === "scroll-behavior" && value === "smooth")
          if (!moving) continue
          motion++
          const gated = context.some((rule) => /prefers-reduced-motion:\s*no-preference/.test(rule))
          expect(gated, name + " " + context.join(" › ") + " { " + property + ": " + value + " }").toBe(true)
        }
      }
    }
    expect(motion).toBeGreaterThan(20)
    // The homepage also switches off anything a later layer could add.
    expect(stylesheets(page("index.html")).join("\n")).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{\s*\.home \*[^{]*\{ transition: none !important; animation: none !important/
    )
  })

  // -------------------------------------------------------------------------------------------------------------
  // Palette contrast, computed from the shipped tokens with the WCAG 2 formula.

  const sitePalette = palettes(tokens)
  const report = palettes(reportTheme(".report"))
  const surfaces = ["--paper", "--surface", "--wash"] as const
  type Pair = readonly [foreground: string, background: string]
  const pairs = (foregrounds: ReadonlyArray<string>, backgrounds: ReadonlyArray<string> = surfaces): Array<Pair> =>
    foregrounds.flatMap((foreground) => backgrounds.map((background) => [foreground, background] as const))
  const shortfalls = (palette: Palette, list: ReadonlyArray<Pair>, minimum: number) =>
    list.map(([foreground, background]) => ({
      pair: foreground + " on " + background,
      ratio: Math.round(contrast(color(`var(${foreground})`, palette), color(`var(${background})`, palette)) * 100) /
        100
    })).filter(({ ratio }) => ratio < minimum)

  it("P35 the WCAG contrast formula matches known reference ratios", () => {
    const none: Palette = new Map()
    expect(contrast(color("#000", none), color("#fff", none))).toBeCloseTo(21, 5)
    expect(contrast(color("#fff", none), color("#fff", none))).toBeCloseTo(1, 5)
    expect(contrast(color("#777777", none), color("#ffffff", none))).toBeCloseTo(4.48, 2)
    expect(contrast(color("rgb(0 0 0 / 50%)", none), color("#ffffff", none))).toBeCloseTo(3.98, 2)
    expect(color("color-mix(in srgb, #000 25%, #fff)", none)).toEqual({ r: 191.25, g: 191.25, b: 191.25, a: 1 })
    expect(() => color("oklch(0.5 0.1 200)", none)).toThrow(/unsupported/)
  })

  it("P35 text tokens reach 4.5:1 on every surface in light and dark", () => {
    const text = pairs(["--ink", "--muted", "--lead", "--accent", "--green", "--bad", "--warning", "--run", "--ran"])
    const fixed: Array<Pair> = [
      ["--paper", "--ink"],
      ["--on-signal", "--signal"],
      ["--on-panel", "--panel"],
      ["--panel-prompt", "--panel"],
      ["--panel-ink", "--panel-action"]
    ]
    for (const scheme of schemes) {
      expect(shortfalls(sitePalette[scheme], [...text, ...fixed], 4.5), "site " + scheme).toEqual([])
      expect(
        shortfalls(
          report[scheme],
          pairs(["--ink", "--muted", "--success", "--bad", "--warning", "--run", "--ran"]),
          4.5
        ),
        "report " + scheme
      ).toEqual([])
    }
    expect(text.length + fixed.length).toBeGreaterThan(30)
  })

  it("P35 focus rings, control borders and status borders reach 3:1 in light and dark", () => {
    const ui: Array<Pair> = [
      ...pairs(["--focus", "--rule"]),
      ["--muted", "--surface"], // field borders and the dashed UNRUN border
      ["--bad", "--surface"], // invalid field border
      ["--run", "--surface"], // unsafe head accent bar
      ["--green", "--surface"] // safe head accent bar
    ]
    for (const scheme of schemes) {
      expect(shortfalls(sitePalette[scheme], ui, 3), "site " + scheme).toEqual([])
      expect(shortfalls(report[scheme], pairs(["--focus", "--rule"]), 3), "report " + scheme).toEqual([])
    }
    // The guide's copy button keeps the dark focus ring on the dark panel in both schemes.
    const css = stylesheets(page("docs.html")).join("\n")
    const panelFocus = css.match(/\.guide \.panel-action:focus-visible \{ outline-color: (#[\da-f]+) \}/)?.[1]
    expect(panelFocus).toBeDefined()
    for (const scheme of schemes) {
      expect(contrast(color(panelFocus ?? "", sitePalette[scheme]), color("var(--panel)", sitePalette[scheme])))
        .toBeGreaterThanOrEqual(3)
    }
  })

  // guide.css paints `.docs blockquote` with the dark `--panel` in both schemes, so a link inside it takes the dark
  // scheme's accent, `--panel-link`, rather than the light scheme's `--accent` (#4438bc on #1b1c2b, 2.03:1).
  it("P35 links inside the guide's dark panels reach 4.5:1 in light and dark", () => {
    const css = stylesheets(page("docs.html")).join("\n")
    expect(css).toMatch(/\.docs blockquote a \{ color: var\(--panel-link\) \}/)
    for (const scheme of schemes) {
      expect(contrast(color("var(--panel-link)", sitePalette[scheme]), color("var(--panel)", sitePalette[scheme])))
        .toBeGreaterThanOrEqual(4.5)
    }
    // The light accent the link used to inherit stays too dark for the panel.
    expect(contrast(color("var(--accent)", sitePalette.light), color("var(--panel)", sitePalette.light))).toBeLessThan(
      3
    )
  })

  // -------------------------------------------------------------------------------------------------------------
  // The real browser

  interface Visit {
    readonly name: string
    readonly scheme: (typeof schemes)[number]
    readonly width: number
    readonly scroll: number
    readonly inner: number
    readonly wide: ReadonlyArray<string>
    readonly moving?: { readonly animations: number; readonly transitions: ReadonlyArray<string> }
    readonly contrast?: {
      readonly checked: number
      readonly unparsed: ReadonlyArray<string>
      readonly panelLinks: number
      readonly failures: ReadonlyArray<string>
    }
  }

  /**
   * One pass over every screen at every width in both schemes with reduced motion: what overflows sideways, what still
   * moves, and which text falls short of WCAG AA against the backdrop the browser actually paints.
   */
  const survey = async (): Promise<ReadonlyArray<Visit>> => {
    const visits: Array<Visit> = []
    for (const scheme of schemes) {
      const { context, tab } = await open({ colorScheme: scheme })
      for (const width of widths) {
        await tab.setViewportSize({ width, height: 900 })
        for (const name of names) {
          await visit(tab, name)
          const layout = await tab.evaluate(() => ({
            scroll: document.documentElement.scrollWidth,
            inner: window.innerWidth,
            wide: [...document.body.querySelectorAll("*")]
              .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 0.5)
              .slice(0, 3).map((element) => element.tagName + "." + element.className.toString())
          }))
          const moving = width === 1440
            ? await tab.evaluate(() => ({
              animations: document.getAnimations().length,
              transitions: [...document.querySelectorAll("*")].filter((element) => {
                const style = getComputedStyle(element)
                return style.transitionDuration.split(",").some((duration) => Number.parseFloat(duration) > 0) ||
                  (style.animationName !== "none" &&
                    style.animationDuration.split(",").some((duration) => Number.parseFloat(duration) > 0))
              }).map((element) => element.tagName + "." + element.className.toString()).slice(0, 3)
            }))
            : undefined
          const measured = width === 320 || width === 1440 ? await tab.evaluate(textContrast) : undefined
          visits.push({
            name,
            scheme,
            width,
            ...layout,
            ...(moving === undefined ? {} : { moving }),
            ...(measured === undefined ? {} : { contrast: measured })
          })
        }
      }
      await context.close()
    }
    return visits
  }
  let surveyed: Promise<ReadonlyArray<Visit>> | undefined
  const surveyOnce = () => (surveyed ??= survey())

  it.skipIf(!browserFound)(
    "P35 no screen scrolls sideways at 320, 720 (1440 at 200% zoom), 768 or 1440 CSS px in light and dark",
    async () => {
      const visits = await surveyOnce()
      expect(visits).toHaveLength(names.length * widths.length * schemes.length)
      for (const { name, scheme, width, scroll, inner, wide } of visits) {
        expect(inner, name).toBe(width)
        expect(scroll, `${name} at ${width}px ${scheme}: ${wide.join(", ")}`).toBeLessThanOrEqual(inner)
      }
      expect(external, "requests left the local server").toEqual([])
    },
    240_000
  )

  it.skipIf(!browserFound)(
    "P35 with reduced motion nothing animates or transitions in light or dark; without it the diagrams move",
    async () => {
      const moving = (await surveyOnce()).filter((visit) => visit.moving !== undefined)
      expect(moving).toHaveLength(names.length * schemes.length)
      for (const visit of moving) {
        expect(visit.moving, visit.name + " " + visit.scheme).toEqual({ animations: 0, transitions: [] })
      }
      // The same screen does animate when the person has not asked for less motion.
      const { context, tab } = await open({ reducedMotion: "no-preference" })
      await visit(tab, "docs/predictive-ci.html")
      expect(await tab.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0)
      await context.close()
    },
    240_000
  )

  it.skipIf(!browserFound)(
    "P35 rendered text reaches 4.5:1 (3:1 when large) at 320 and 1440 px in light and dark, guide panel links included",
    async () => {
      const measured = (await surveyOnce()).flatMap(
        (visit) => (visit.contrast === undefined ? [] : [{ visit, ...visit.contrast }])
      )
      expect(measured).toHaveLength(names.length * 2 * schemes.length)
      for (const { visit, checked, unparsed, failures } of measured) {
        const where = `${visit.name} ${visit.scheme} ${visit.width}px`
        expect(checked, where).toBeGreaterThan(5)
        expect(unparsed, where).toEqual([])
        expect(failures.map((failure) => where + " " + failure)).toEqual([])
      }
      // Links inside the guide's dark panels were measured in both schemes.
      for (const scheme of schemes) {
        const links = measured.filter(({ visit }) => visit.scheme === scheme)
          .reduce((sum, { panelLinks }) => sum + panelLinks, 0)
        expect(links, scheme).toBeGreaterThan(0)
      }
    },
    240_000
  )

  it.skipIf(!browserFound)(
    "P35 Tab moves forward through controls in document order, each with a visible focus ring on screen",
    async () => {
      let stops = 0
      for (const width of [320, 1440]) {
        const { context, tab } = await open({ width })
        for (const name of names) {
          await visit(tab, name)
          await tab.evaluate(recordFocus)
          for (let press = 0; press < 16; press++) await tab.keyboard.press("Tab")
          const { ordered, focused } = await tab.evaluate(focusReport)
          expect(focused.length, name).toBeGreaterThan(3)
          expect(ordered, `${name} at ${width}px: Tab order follows the document`).toBe(true)
          for (const stop of focused) {
            expect(stop.ring, `${name} at ${width}px: ${stop.label} has no focus ring`).toBe(true)
            expect(stop.onScreen, `${name} at ${width}px: ${stop.label} is off screen`).toBe(true)
          }
          stops += focused.length
        }
        await context.close()
      }
      expect(stops).toBeGreaterThan(names.length * 2 * 4)
    },
    120_000
  )

  it.skipIf(!browserFound)(
    "P35 the skip link is the first stop, appears on focus and moves focus into main",
    async () => {
      const skipping = names.filter((name) => page(name).includes("class=\"skip\" href=\"#main\""))
      expect(skipping).toEqual(["contact.html", "index.html", "invite.html"])
      for (const width of [320, 1440]) {
        const { context, tab } = await open({ width })
        for (const name of skipping) {
          await visit(tab, name)
          const skip = tab.locator("a.skip")
          expect(
            await skip.evaluate((element) => element.getBoundingClientRect().bottom <= 0),
            name + " hidden until focused"
          )
            .toBe(true)
          await tab.keyboard.press("Tab")
          expect(await skip.evaluate((element) => element === document.activeElement), name).toBe(true)
          const shown = await skip.evaluate((element) => {
            const rect = element.getBoundingClientRect()
            return rect.top >= 0 && rect.bottom <= window.innerHeight && rect.width > 1 && rect.height > 1
          })
          expect(shown, name + " skip link is visible on focus").toBe(true)
          await tab.keyboard.press("Enter")
          expect(new URL(tab.url()).hash).toBe("#main")
          await tab.keyboard.press("Tab")
          const inMain = await tab.evaluate(() =>
            document.querySelector("main")?.contains(document.activeElement) === true
          )
          expect(inMain, name + " next Tab lands inside main").toBe(true)
        }
        await context.close()
      }
    },
    60_000
  )

  it.skipIf(!browserFound)(
    "P35 focus returns to the Products button after its menu closes with Escape",
    async () => {
      const withMenu = names.filter((name) => page(name).includes("<smithers-products"))
      expect(withMenu.length).toBeGreaterThan(names.length - 2)
      for (const name of ["index.html", "docs.html", "contact.html"]) {
        expect(withMenu, name).toContain(name)
        for (const width of [320, 1440]) {
          const { context, tab } = await open({ width })
          await visit(tab, name)
          const button = tab.locator("smithers-products button")
          const menu = tab.locator("smithers-products nav")
          await button.focus()
          await tab.keyboard.press("Enter")
          await expect.poll(() => menu.evaluate((element) => element.matches(":popover-open"))).toBe(true)
          await tab.keyboard.press("ArrowDown")
          const inside = await menu.evaluate((element) => {
            const root = element.getRootNode()
            return root instanceof ShadowRoot && root.activeElement !== null && element.contains(root.activeElement)
          })
          expect(inside, `${name} at ${width}px: focus moves into the menu`).toBe(true)
          await tab.keyboard.press("Escape")
          expect(await menu.evaluate((element) => element.matches(":popover-open")), name).toBe(false)
          const restored = await button.evaluate((element) => {
            const root = element.getRootNode()
            return root instanceof ShadowRoot && root.activeElement === element
          })
          expect(restored, `${name} at ${width}px: focus is back on the Products button`).toBe(true)
          await context.close()
        }
      }
    },
    60_000
  )

  it.skipIf(!browserFound)(
    "P35 one action makes exactly one live announcement: copying a prompt and inspecting a job",
    async () => {
      const { context, tab } = await open()
      await visit(tab, "docs/getting-started/quickstart.html")
      expect(await tab.evaluate(watchLive)).toBeGreaterThanOrEqual(2)
      await tab.locator(".prompt button").first().focus()
      await tab.keyboard.press("Enter")
      await expect.poll(() => tab.evaluate(liveChanges)).toHaveLength(1)
      expect((await tab.evaluate(liveChanges))[0]).toMatch(/^(Copied|Selected · copy manually)$/)

      await visit(tab, "docs/about/benchmarks.html")
      await tab.locator(".instrument input[value=failure]").focus()
      await tab.keyboard.press("Space")
      expect(await tab.locator(".instrument .display.failure").isVisible()).toBe(true)
      expect(await tab.evaluate(watchLive)).toBeGreaterThanOrEqual(2)
      const job = tab.locator(".instrument .failure .job:not(.broken)").first()
      const [jobName = "", state = "", finish = ""] = (await job.getAttribute("aria-label"))?.split(" · ") ?? []
      expect(state).toBe("Passed")
      await job.focus()
      await expect.poll(() => tab.evaluate(liveChanges)).toHaveLength(1)
      // The region names the job, then its state and finish times.
      const announced = (await tab.evaluate(liveChanges))[0] ?? ""
      expect(announced.startsWith(jobName) && jobName !== "", announced).toBe(true)
      expect(announced.endsWith(state + " · " + finish) && finish.startsWith("Finish "), announced).toBe(true)
      await context.close()
    },
    60_000
  )

  it.skipIf(!browserFound)(
    "P35 on a 320 px screen every UNRUN revision shows its text and a dashed border, in light and dark",
    async () => {
      for (const colorScheme of schemes) {
        const { context, tab } = await open({ colorScheme, width: 320 })
        await visit(tab, "index.html")
        const revisions = await tab.locator(".revisions li").evaluateAll((items) =>
          items.map((item) => ({
            status: item.className,
            text: item instanceof HTMLElement ? item.innerText.replace(/\s+/g, " ").trim() : "",
            border: getComputedStyle(item).borderTopStyle,
            visible: item.checkVisibility()
          }))
        )
        expect(revisions).toHaveLength(5)
        expect(revisions.filter(({ status }) => status === "unrun")).toHaveLength(3)
        for (const revision of revisions) {
          expect(revision.visible).toBe(true)
          expect(revision.border).toBe(revision.status === "unrun" ? "dashed" : "solid")
          if (revision.status === "unrun") expect(revision.text).toMatch(/^□ [0-9a-f]{8} UNRUN$/)
        }
        await context.close()
      }
    },
    60_000
  )
})

// ---------------------------------------------------------------------------------------------------------------
// Functions the browser runs. They are serialized into the page, so they close over nothing.

interface FocusStop {
  readonly label: string
  readonly ring: boolean
  readonly onScreen: boolean
}
interface FocusLog {
  p35Focus?: Array<{ readonly host: Element; readonly stop: FocusStop }>
  p35Live?: () => Array<string>
}

/** Records every focus move: the element in the document, whether a ring is drawn, and whether it is on screen. */
function recordFocus(): void {
  const log = window as Window & FocusLog
  const seen: NonNullable<FocusLog["p35Focus"]> = []
  log.p35Focus = seen
  document.addEventListener("focusin", (event) => {
    if (!(event.target instanceof Element)) return
    let active: Element | null = event.target
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
    if (active === null) return
    const ring = (element: Element | null | undefined) => {
      if (element === null || element === undefined) return false
      const style = getComputedStyle(element)
      return style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2
    }
    // The ring is on the element, on the styled label after a visually hidden input, or on the field's wrapper.
    const parents = [active.parentElement, active.parentElement?.parentElement]
    const shown = ring(active) || ring(active.nextElementSibling) ||
      parents.some((parent) => parent?.matches(":focus-within") === true && ring(parent))
    const rect = active.getBoundingClientRect()
    seen.push({
      host: event.target,
      stop: {
        label: active.tagName + " " + (active.getAttribute("href") ?? active.textContent ?? "").trim().slice(0, 40),
        ring: shown,
        onScreen: rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth
      }
    })
  })
}

/** The focus stops up to where Tab wrapped back to the first one, and whether they follow document order. */
function focusReport(): { readonly ordered: boolean; readonly focused: ReadonlyArray<FocusStop> } {
  const log = window as Window & FocusLog
  const all = log.p35Focus ?? []
  const wrap = all.findIndex((entry, i) => i > 0 && entry.host === all[0]?.host)
  const stops = wrap < 0 ? all : all.slice(0, wrap)
  const ordered = stops.every((entry, i) => {
    const before = stops[i - 1]
    return before === undefined || before.host === entry.host ||
      (before.host.compareDocumentPosition(entry.host) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  })
  return { ordered, focused: stops.map((entry) => entry.stop) }
}

/** Starts watching the page's live regions; returns how many there are. */
function watchLive(): number {
  const regions = [...document.querySelectorAll("[aria-live]:not([aria-live=off]), [role=status], [role=alert]")]
  const before = regions.map((region) => region.textContent ?? "")
  const log = window as Window & FocusLog
  log.p35Live = () =>
    regions.flatMap((region, i) => (region.textContent ?? "") === before[i] ? [] : [(region.textContent ?? "").trim()])
  return regions.length
}
/** The text of each live region that changed since `watchLive`. */
function liveChanges(): Array<string> {
  const log = window as Window & FocusLog
  return log.p35Live?.() ?? []
}

/** WCAG AA text contrast of every visible text run against the opaque backdrop the browser paints behind it. */
function textContrast(): {
  readonly checked: number
  readonly unparsed: Array<string>
  readonly panelLinks: number
  readonly failures: Array<string>
} {
  interface Color {
    readonly r: number
    readonly g: number
    readonly b: number
    readonly a: number
  }
  const parse = (value: string): Color | undefined => {
    const srgb = value.match(/^color\(srgb ([^)]+)\)$/)
    const rgb = value.match(/^rgba?\(([^)]+)\)$/)
    const parts = (srgb?.[1] ?? rgb?.[1])?.split(/[\s,/]+/).filter(Boolean).map(Number) ?? []
    const [r, g, b, a = 1] = parts
    if (r === undefined || g === undefined || b === undefined) return undefined
    const scale = srgb === null ? 1 : 255
    return { r: r * scale, g: g * scale, b: b * scale, a }
  }
  const blend = (top: Color, bottom: Color): Color => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1
  })
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = (c: Color) => 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b)
  const failures: Array<string> = []
  const unparsed: Array<string> = []
  let checked = 0
  let panelLinks = 0
  const seen = new Set<Element>()
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode
    const element = text.parentElement
    if (element === null || seen.has(element) || (text.textContent ?? "").trim() === "") continue
    seen.add(element)
    if (element.closest("svg, script, style, template") !== null) continue
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const rect = element.getBoundingClientRect()
    if (rect.width <= 1 || rect.height <= 1) continue
    const style = getComputedStyle(element)
    const foreground = parse(style.color)
    if (foreground === undefined) {
      unparsed.push(style.color)
      continue
    }
    // Stack translucent backgrounds up to the first opaque one. Text over an image or a translucent layer of the
    // whole element (opacity) has no single backdrop and is left out.
    const layers: Array<Color> = []
    let backdrop: Color | undefined
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const own = getComputedStyle(node)
      if (Number.parseFloat(own.opacity) < 1 || own.backgroundImage !== "none") break
      const background = parse(own.backgroundColor)
      if (background === undefined) {
        unparsed.push(own.backgroundColor)
        break
      }
      if (background.a === 1) {
        backdrop = layers.reduceRight((below, layer) => blend(layer, below), background)
        break
      }
      if (background.a > 0) layers.push(background)
    }
    if (backdrop === undefined) continue
    const a = luminance(blend(foreground, backdrop))
    const b = luminance(backdrop)
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    const size = Number.parseFloat(style.fontSize)
    const large = size >= 24 || (size >= 18.66 && Number.parseInt(style.fontWeight, 10) >= 700)
    checked++
    if (element.closest("a") !== null && element.closest(".docs blockquote") !== null) panelLinks++
    if (ratio < (large ? 3 : 4.5)) {
      failures.push(
        element.tagName + " “" + (text.textContent ?? "").trim().slice(0, 30) + "” " + style.color + " " +
          ratio.toFixed(2) + ":1"
      )
    }
  }
  return { checked, unparsed, panelLinks, failures }
}
