#!/usr/bin/env node
/** Check built links, assets, redirects, and URLs emitted outside the site. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { APP_ROUTES, decoded, isDocsPath, ORIGIN, readRedirects, redirectOf } from "./site-routes.mjs"

const siteRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const entities = { amp: "&", apos: "'", gt: ">", lt: "<", quot: "\"" }
/** Attribute text with its character references read, each once. */
const decode = (value) =>
  value.replace(
    /&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi,
    (reference, decimal, hex, name) =>
      name !== undefined
        ? entities[name] ?? reference
        : String.fromCodePoint(Number.parseInt(decimal ?? hex, decimal ? 10 : 16))
  )

/** The values of one attribute in a page's markup, in either quote style. */
const attribute = (html, name) =>
  [...html.matchAll(new RegExp(`(?<![\\w-])${name}=(?:"([^"]*)"|'([^']*)')`, "g"))].map((match) =>
    decode(match[1] ?? match[2])
  )

/** The URLs of one `srcset`: a width or density descriptor may follow each. */
const candidates = (srcset) => srcset.split(/,\s+/).map((candidate) => candidate.trim().split(/\s+/)[0])

/*
 * The static-asset headers file, as Cloudflare reads it: a path rule line
 * followed by indented `Name: value` lines. Only the /_astro/* block is
 * checked; the site adds no other rule.
 * https://developers.cloudflare.com/workers/static-assets/headers/
 */
function readHeaders(root) {
  const path = join(root, "_headers")
  if (!existsSync(path)) return new Map()
  const rules = new Map()
  let current
  for (const [index, line] of readFileSync(path, "utf8").split("\n").entries()) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    if (!/^\s/.test(line)) {
      current = new Map()
      rules.set(trimmed, current)
      continue
    }
    const separator = trimmed.indexOf(":")
    if (current === undefined || separator === -1) {
      throw new Error(`_headers:${index + 1}: unsupported header line: ${trimmed}`)
    }
    current.set(trimmed.slice(0, separator).trim().toLowerCase(), trimmed.slice(separator + 1).trim())
  }
  return rules
}

/**
 * The headers every /_astro chunk must carry: each file name carries a
 * content hash, so a browser may keep it for a year.
 */
export const ASSET_HEADERS = Object.freeze({
  "cache-control": "public, max-age=31536000, immutable"
})

export function checkAssetHeaders(root) {
  const rules = readHeaders(root)
  const astro = rules.get("/_astro/*")
  if (astro === undefined) return ["_headers: missing the /_astro/* rule"]
  const failures = []
  for (const [name, value] of Object.entries(ASSET_HEADERS)) {
    const got = astro.get(name)
    if (got !== value) failures.push(`_headers: /_astro/* must set ${name}: ${value} (got ${got ?? "nothing"})`)
  }
  return failures
}

export async function releaseReferences(repoRoot) {
  const { migrationUrl, removedVerbs, removedFlags } = await import(
    pathToFileURL(join(repoRoot, "packages/smithers/src/Unsupported.ts"))
  )
  const { legacyArguments } = await import(
    pathToFileURL(join(repoRoot, "packages/smithers/src/cli/Compatibility.ts"))
  )
  // gen-cli-data emits one anchor per removal plus the literal anchors other
  // CLI modules write by hand, so the generated table is wider than this file.
  const removed = JSON.parse(readFileSync(join(repoRoot, "apps/site/src/data/removed-commands.json"), "utf8"))
  if (
    removed.migrationUrl !== migrationUrl || !Array.isArray(removed.anchors) || removed.anchors.length === 0 ||
    removed.anchors.some((anchor) => typeof anchor !== "string" || anchor.length === 0)
  ) {
    throw new Error("Regenerate the CLI removal URL table before building the site")
  }
  const anchors = new Set(removed.anchors)
  // Check new runtime entries even before the generated table is refreshed.
  // The public bin enters Unsupported.refusal only through legacyArguments.
  for (const verb of removedVerbs) {
    if (legacyArguments([verb.name]) !== undefined) anchors.add(verb.name)
  }
  for (const flag of removedFlags) anchors.add(flag.anchor)
  const changelog = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8")
  const changelogUrls = new Set(
    [...changelog.matchAll(
      /https:\/\/smithers\.sh\/changelogs\/\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?(?:#[0-9A-Za-z_-]+)?/g
    )].map((match) => match[0])
  )
  if (!changelogUrls.size) throw new Error("Cannot find the changelog's site URL")
  return [
    migrationUrl,
    migrationUrl + "/",
    ...[...anchors].map((anchor) => `${migrationUrl}#${anchor}`),
    ...changelogUrls
  ]
}

const redirectsOf = (root) => {
  const path = join(root, "_redirects")
  return existsSync(path) ? readRedirects(readFileSync(path, "utf8")) : []
}

const pageUrl = (root, page) =>
  new URL(relative(root, page).split(sep).map((segment) => encodeURIComponent(segment)).join("/"), ORIGIN + "/")

/**
 * The pages and redirects of a build that production never asks for, because
 * the app answers their paths. The host serves `404.html` for a missing page,
 * so it needs no path of its own.
 */
export function checkRoutes(root) {
  const failures = []
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const page = join(entry.parentPath, entry.name)
    if (!entry.name.endsWith(".html") || relative(root, page) === "404.html") continue
    const { pathname } = pageUrl(root, page)
    if (!isDocsPath(pathname)) failures.push(`${relative(root, page)}: the app answers ${pathname}, not this build`)
  }
  for (const { source, line } of redirectsOf(root)) {
    if (!isDocsPath(source)) failures.push(`_redirects:${line}: the app answers ${source}, not this build`)
  }
  return failures
}

/**
 * Every same-site reference a built page, a docs Markdown copy, a required
 * release URL or a `_redirects` source names must land on a file of this
 * build, through at most the redirects `_redirects` declares, with its
 * fragment present on the page.
 */
export function checkBuiltSite(root, requiredReferences = []) {
  const pages = new Map()
  const failures = new Set()
  const redirects = redirectsOf(root)
  // The docs pages' Markdown copies (scripts/sync-app-docs.mjs) link pages and
  // screenshots by absolute smithers.sh URL; each must land in this build.
  const markdown = new Map()
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith(".md")) {
        markdown.set(
          path,
          [...readFileSync(path, "utf8").matchAll(/\]\((https:\/\/smithers\.sh\/[^)\s]*)\)/g)].map((match) => match[1])
        )
      } else if (entry.name.endsWith(".html")) {
        const html = readFileSync(path, "utf8")
        pages.set(path, {
          ids: new Set(attribute(html, "id")),
          references: [
            ...attribute(html, "(?:href|src)"),
            ...attribute(html, "srcset").flatMap(candidates),
            // Social crawlers fetch these images; a missing file renders a blank card.
            ...[...html.matchAll(/<meta\s+(?:property|name)="(?:og|twitter):image"\s+content="([^"]*)"/g)]
              .map((match) => decode(match[1]))
          ]
        })
      }
    }
  }
  if (!existsSync(root)) throw new Error("Build the site before checking its links")
  walk(root)
  // The URL a reference resolves to, or undefined when this origin does not
  // serve it: an external link, a mailto:/data: reference, or an unparseable
  // value. `base` is the page that emitted the reference, so a
  // document-relative or fragment-only href resolves the way a browser
  // reading that page resolves it.
  function siteUrl(reference, base) {
    let url
    try {
      url = new URL(reference, base)
    } catch {
      return undefined
    }
    return url.origin === ORIGIN ? url : undefined
  }
  function check(reference, source, base = ORIGIN) {
    let url = siteUrl(reference, base)
    if (url === undefined) {
      failures.add(`${source}: required URL leaves the site: ${reference}`)
      return
    }
    const visited = new Set()
    while (true) {
      if (visited.has(url.pathname) || visited.size >= 32) {
        failures.add(`${source}: redirect cycle or excessive chain at ${url.pathname}: ${reference}`)
        return
      }
      visited.add(url.pathname)
      const destination = redirectOf(redirects, url.pathname)
      if (destination === undefined) break
      if (destination.origin !== ORIGIN) return
      // HTTP redirects without an explicit fragment inherit the original one.
      if (destination.hash === "") destination.hash = url.hash
      url = destination
    }
    if (APP_ROUTES.includes(url.pathname) && !url.hash) return
    const pathname = decoded(url.pathname)
    const fragment = decoded(url.hash.slice(1))
    if (pathname === undefined || fragment === undefined) {
      failures.add(`${source}: malformed percent escape: ${reference}`)
      return
    }
    let target = join(root, pathname)
    if (existsSync(target) && statSync(target).isDirectory()) target = join(target, "index.html")
    if (!existsSync(target)) failures.add(`${source}: missing ${reference} (resolved to ${url.pathname})`)
    else if (
      fragment && !(visited.size > 1 && url.pathname === "/docs/installation/") && pages.has(target) &&
      !pages.get(target).ids.has(fragment)
    ) {
      failures.add(`${source}: missing anchor ${reference} (resolved to ${url.pathname}${url.hash})`)
    }
  }
  for (const [page, { references }] of pages) {
    // A page's own URL: the base a browser resolves its references against.
    // Every internal form reaches the same check that way, whether the page
    // writes a full site URL (the social card), a root-relative path, a
    // document-relative path, or a bare fragment naming its own headings.
    const base = pageUrl(root, page)
    for (const reference of references) {
      if (/^https:\/\/github\.com\/apps\/smithers(?:[/?#]|$)/.test(reference)) {
        failures.add(`${relative(root, page)}: retired GitHub App URL: ${reference}`)
      }
      if (
        reference.startsWith(
          "https://github.com/smithersai/smithers/edit/main/apps/site/src/content/docs/src/content/docs/"
        )
      ) {
        failures.add(`${relative(root, page)}: duplicated edit path: ${reference}`)
      }
      if (siteUrl(reference, base) === undefined) continue
      check(reference, relative(root, page), base)
    }
  }
  for (const [file, references] of markdown) {
    for (const reference of references) check(reference, relative(root, file))
  }
  for (const reference of requiredReferences) check(reference, "release URL")
  for (const { source } of redirects) check(source, "_redirects")
  return { pageCount: pages.size, requiredReferenceCount: requiredReferences.length, failures: [...failures] }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(siteRoot, "dist")
  // Keep links indexed by the former Mintlify site working after the cutover.
  // The captured sitemap is independent of _redirects, so deleting an alias
  // cannot silently remove the URL from this check as well.
  const legacy = JSON.parse(readFileSync(join(siteRoot, "src/data/mintlify-paths.json"), "utf8"))
  const result = checkBuiltSite(
    root,
    [
      ...await releaseReferences(resolve(siteRoot, "../..")),
      ...legacy.paths.flatMap((path) => [path, path + "/"])
    ]
  )
  // The files a static host needs beyond the pages: the 404 page it serves for
  // an unknown path, the icons and robots.txt.
  for (const file of ["404.html", "favicon.png", "apple-touch-icon.png", "robots.txt"]) {
    if (!existsSync(join(root, file))) result.failures.push(`${file}: missing from the build`)
  }
  result.failures.push(...checkAssetHeaders(root))
  result.failures.push(...checkRoutes(root))
  for (const name of ["llms.txt", "llms-full.txt"]) {
    if (
      !existsSync(join(root, name)) ||
      !readFileSync(join(siteRoot, "public", name)).equals(readFileSync(join(root, name)))
    ) {
      result.failures.push(`${name}: built content differs from the current generated source`)
    }
  }
  for (const failure of result.failures) console.error(failure)
  console.log(
    `check-built-site: ${result.pageCount} pages, ${result.requiredReferenceCount} required URLs, ${result.failures.length} failures`
  )
  if (result.failures.length) process.exitCode = 1
}
