#!/usr/bin/env node
/**
 * sync-api-docs.mjs
 *
 * Stitches each published package's colocated docs/api.md into a Starlight
 * reference page at src/content/docs/docs/reference/api/<short-name>.mdx.
 *
 * The colocated api.md stays the source of truth; this script rewrites the
 * links that targeted the old vocs routes, strips the stale generator
 * sentence, and prepends frontmatter. `--check` reports drift instead of
 * writing, so CI can fail when a package's docs change without a re-sync.
 *
 * Usage: node apps/site/scripts/sync-api-docs.mjs [--check]
 */
import { readdirSync, readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync } from "node:fs"
import { join, relative, dirname, posix } from "node:path"
import { fileURLToPath } from "node:url"
import { libraryPackages } from "../../../packages/repo-targets/scripts/workspace-packages.mjs"
import { mapMarkdownProse } from "./docs-text.mjs"

const packageDocsByName = new Map(libraryPackages().map(({ name, dir }) => [name, `https://github.com/smithersai/smithers/tree/main/${dir}/docs`]))
const buildRepository = "https://github.com/smithersai/smithers-ci"
const smithersRepository = "https://github.com/smithersai/smithers"
const buildRoot = "packages/smithers/build"
const packagePathOf = (pkg) => pkg.sourceDir ?? relative(repoRoot, pkg.dir).split("\\").join("/")
const repositoryForPath = (path) => path === buildRoot || path.startsWith(buildRoot + "/") ? buildRepository : smithersRepository
const apiShortBySiteSlug = new Map([["smithers-patterns", "patterns"], ["smithers-sync", "sync"]])

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = join(siteRoot, "..", "..")
const outDir = join(siteRoot, "src/content/docs/docs/reference/api")
const checkMode = process.argv.includes("--check")

/**
 * reference/api/ is shared with scripts/ingest-reference.mjs, which owns the
 * pages for packages that carry agent-written docs/reference/*.md (wired into
 * //apps/site:referenceIngest). Those slugs are skipped here so a re-run can
 * never clobber their pages. As their coverage grows, add the slugs below.
 */
const foreignOwned = new Set(["flow", "engine", "targets"])

/** Discover published packages carrying a colocated docs/api.md. */
function discover() {
  const roots = [join(repoRoot, "packages")]
  const found = []
  const walk = (dir, depth) => {
    if (depth > 4) return
    if (dir.includes("node_modules") || dir.includes("/dist")) return
    const pkgPath = join(dir, "package.json")
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
        const apiPath = join(dir, "docs", "api.md")
        if (pkg.publishConfig?.access === "public" && pkg.name?.startsWith("@smthrs/") && existsSync(apiPath)) {
          found.push({ name: pkg.name, description: pkg.description ?? "", dir, apiPath, manifest: pkg })
        }
      } catch {
        /* not a parseable package.json; keep walking */
      }
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules" && entry.name !== "dist") {
        walk(join(dir, entry.name), depth + 1)
      }
    }
  }
  for (const root of roots) walk(root, 0)
  for (const [short, sourceDir] of [["build", buildRoot], ["build-cli", buildRoot + "/build-cli"], ["targets", buildRoot + "/targets"]]) {
    const dir = join(repoRoot, "node_modules", "@smthrs", short)
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
    const apiPath = join(dir, "docs", "api.md")
    if (!existsSync(apiPath)) continue
    found.push({ name: manifest.name, description: manifest.description, dir, apiPath, manifest, sourceDir })
    packageDocsByName.set(manifest.name, buildRepository + "/tree/main/" + sourceDir + "/docs")
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

const yamlQuote = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\s+/g, " ").trim()}"`

/** Rewrite old vocs-era links to Starlight routes. Returns [text, warnings]. */
function rewriteLinks(text, pkg) {
  const warnings = []
  let out = text.replace(/https:\/\/github\.com\/smithersai\/smithers\/(tree|blob|edit)\/main\/packages\/smithers\/build\b/g, buildRepository + "/$1/main/" + buildRoot)
  // /api/<pkg> and https://smithers.sh/api/<pkg> -> /docs/reference/api/<pkg>/
  out = out.replace(
    /\]\((?:https:\/\/smithers\.sh)?\/api\/([a-z0-9-]+)(#[^)]+)?\)/gi,
    (_m, seg, frag) => {
      const short = apiShortBySiteSlug.get(seg.toLowerCase()) ?? seg.toLowerCase()
      return `](/docs/reference/api/${short}/${frag ?? ""})`
    }
  )
  // Bare /api -> the API overview
  out = out.replace(/\]\((?:https:\/\/smithers\.sh)?\/api\)/gi, "](/docs/reference/api/)")
  // /pkg/<slug>/<path> -> the page on that package's own site. Only the API
  // page of a package is mirrored onto smithers.sh, so every other page of the
  // fleet is reachable from here only at its own hostname.
  out = out.replace(
    /\]\(\/pkg\/([a-z0-9-]+)((?:\/[^#)]*)?)(#[^)]+)?\)/gi,
    (_m, seg, rest, frag) => {
      const path = (rest ?? "").replace(/^\/+|\/+$/g, "")
      return `](https://${seg.toLowerCase()}.smithers.sh${path === "" ? "/" : `/${path}/`}${frag ?? ""})`
    }
  )
  // /cli and /cli/<verb> -> /docs/reference/cli/...
  out = out.replace(/\]\((?:https:\/\/smithers\.sh)?\/cli\/([a-z0-9-]+)(#[^)]+)?\)/gi, (_m, seg, frag) => `](/docs/reference/cli/${seg.toLowerCase()}/${frag ?? ""})`)
  out = out.replace(/\]\((?:https:\/\/smithers\.sh)?\/cli\)/gi, "](/docs/reference/cli/)")
  // A package README is read on npmjs.com, where a site-relative href is a
  // 404, so it spells the published route in full. The same sentence reaches
  // this site through api.md, where the route is already local.
  out = out.replace(
    /\]\(https:\/\/smithers\.sh(\/docs\/reference\/cli\/(?:[a-z0-9-]+\/)?)(#[^)]+)?\)/gi,
    (_m, path, frag) => `](${path}${frag ?? ""})`
  )
  // smithers.sh/migration/1.0 -> site-relative. The guide is the page at
  // /migration/1.0/ (migration-guide.mjs), outside the /docs tree.
  out = out.replace(/\]\(https:\/\/smithers\.sh\/migration\/1\.0(#[^)]+)?\)/gi, (_m, frag) => `](/migration/1.0/${frag ?? ""})`)
  // A source page links another package by a relative path, so the link works
  // where the page is read on GitHub. Another package's api.md is a page on
  // this site; any other file outside this docs folder is read on GitHub.
  const repoRel = packagePathOf(pkg) + "/docs/api.md"
  out = out.replace(
    /\]\(((?:\.\.\/)+(?:[a-z0-9_.-]+\/)*[a-z0-9_.-]+\.md)(#[^)]+)?\)/gi,
    (_m, path, frag) => {
      const target = posix.join(posix.dirname(repoRel), path)
      const short = apiShortByPath.get(target)
      return short === undefined
        ? `](${repositoryForPath(target)}/blob/main/${target}${frag ?? ""})`
        : `](/docs/reference/api/${short}/${frag ?? ""})`
    }
  )
  // Relative links remain precise file links in the package's source docs.
  const docsDirUrl = `${repositoryForPath(repoRel)}/blob/main/${dirname(repoRel)}`
  const relTarget = (file, frag) => `${docsDirUrl}/${file.replace(/^\.\//, "")}${frag ?? ""}`
  out = out.replace(/\]\((\.\/)?((?:[a-z0-9-]+\/)*[a-z0-9-]+\.md)(#[^)]+)?\)/gi, (_m, _dot, f, frag) => `](${relTarget(f, frag)})`)
  // Anything still pointing at smithers.sh is suspect: report it.
  for (const m of out.matchAll(/\]\(https:\/\/smithers\.sh([^)]*)\)/g)) {
    warnings.push(`unrewritten smithers.sh link: ${m[1]}`)
  }
  return [out, warnings]
}

function transform(pkg) {
  const warnings = []
  let body = readFileSync(pkg.apiPath, "utf8").trimStart()
  // A source may carry its own frontmatter (the per-package sites require
  // it); this page keeps exactly the script's block, so the source's goes.
  body = body.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "").trimStart()
  // Strip a leading H1: frontmatter title owns the page heading.
  body = body.replace(/^#\s+[^\n]+\n+/, "")
  // The old generator appended export tables; the line is stale here.
  const stale = /The export tables at the end of the page are generated[^\n]*\n?/g
  if (stale.test(body)) {
    body = body.replace(stale, "")
  }
  const [rewritten, linkWarnings] = rewriteLinks(body, pkg)
  warnings.push(...linkWarnings)
  // Em/en dash scan outside fences: warn so the gate owner can fix upstream.
  const prose = rewritten.replace(/```[\s\S]*?```/g, "")
  const dashes = (prose.match(/[—–]/g) ?? []).length
  if (dashes > 0) warnings.push(`${dashes} em/en dash(es) outside code fences`)
  const short = pkg.name.replace("@smthrs/", "")
  if (foreignOwned.has(short)) return { short, page: null, warnings: [] }
  const packagePath = packagePathOf(pkg)
  const packageDocs = packageDocsByName.get(pkg.name)
  const siteLink = packageDocs === undefined ? "" : ` · [package docs](${packageDocs})`
  const sourceLinks = `> **Source:** [implementation](${repositoryForPath(packagePath)}/tree/main/${packagePath}/src) · [reference source](${repositoryForPath(packagePath)}/blob/main/${packagePath}/docs/api.md)${siteLink}`
  // `private: true` is what keeps a package off npm; publishConfig.access
  // alone does not. Say so on the page, so the roster label and the reference
  // page cannot disagree about what a reader can install.
  const privateNote = pkg.manifest.private === true
    ? `\n\n> **workspace-private:** \`${pkg.name}\` is documented for contributors and is not installable from npm.`
    : ""
  const relatedPackages = [...new Set([
    ...Object.keys(pkg.manifest.dependencies ?? {}),
    ...Object.keys(pkg.manifest.peerDependencies ?? {})
  ])].filter((name) => apiPackageNames.has(name)).sort()
  const relatedLinks = relatedPackages.length === 0 ? "" : `\n\n> **Related APIs:** ${relatedPackages.map((name) => `[\`${name}\`](/docs/reference/api/${name.replace("@smthrs/", "")}/)`).join(" · ")}`
  // MDX has no HTML comments; the colocated READMEs mark generated regions with them.
  const mdxBody = mapMarkdownProse(rewritten.trim(), (prose) => prose.replace(/<!--([\s\S]*?)-->/g, "{/*$1*/}"))
  const page = `---
title: ${yamlQuote(pkg.name)}
description: ${yamlQuote(pkg.description)}
editUrl: ${yamlQuote(`${repositoryForPath(packagePath)}/edit/main/${packagePath}/docs/api.md`)}
---

{/* Generated by apps/site/scripts/sync-api-docs.mjs from ${packagePathOf(pkg) + "/docs/api.md"}. Edit the source file, then re-run the script. */}

${sourceLinks}${privateNote}${relatedLinks}

${mdxBody}
`
  return { short, page, warnings }
}

const packages = discover()
const apiPackageNames = new Set(packages.map((pkg) => pkg.name))
/** Repository path of each package's api.md -> its page under /docs/reference/api/. */
const apiShortByPath = new Map(
  packages.map((pkg) => [packagePathOf(pkg) + "/docs/api.md", pkg.name.replace("@smthrs/", "")])
)
if (packages.length === 0) {
  throw new Error("sync-api-docs: no published packages with docs/api.md found")
}

let drift = 0
let written = 0
const allWarnings = []
const expectedPaths = new Set()
for (const pkg of packages) {
  const { short, page, warnings } = transform(pkg)
  if (page === null) continue
  written++
  const outPath = join(outDir, `${short}.mdx`)
  expectedPaths.add(outPath)
  for (const w of warnings) allWarnings.push(`${pkg.name}: ${w}`)
  if (checkMode) {
    if (!existsSync(outPath) || readFileSync(outPath, "utf8") !== page) {
      console.error(`drift: ${relative(siteRoot, outPath)}`)
      drift++
    }
  } else {
    mkdirSync(outDir, { recursive: true })
    writeFileSync(outPath, page)
  }
}

// Prune only this generator's pages; ingest-reference owns other files here.
for (const name of readdirSync(outDir)) {
  const path = join(outDir, name)
  if (!name.endsWith(".mdx") || expectedPaths.has(path)) continue
  if (!readFileSync(path, "utf8").includes("Generated by apps/site/scripts/sync-api-docs.mjs from ")) continue
  if (checkMode) { console.error(`retired: ${relative(siteRoot, path)}`); drift++ }
  else unlinkSync(path)
}

console.log(`${checkMode ? "checked" : "wrote"} ${written} API pages (${packages.length - written} skipped, owned by ingest-reference.mjs):`)
for (const p of packages) console.log(`  ${p.name}`)
if (allWarnings.length > 0) {
  console.log("warnings:")
  for (const w of allWarnings) console.log(`  ${w}`)
}
if (checkMode && drift > 0) {
  console.error(`sync-api-docs: ${drift} page(s) out of date; run node apps/site/scripts/sync-api-docs.mjs`)
  // exitCode rather than an exit call: exiting can drop queued output on a macOS
  // pipe, which reads as a failure with no reason.
  process.exitCode = 1
}
