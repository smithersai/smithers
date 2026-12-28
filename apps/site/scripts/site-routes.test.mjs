/** The `_redirects` reader every gate shares, and the committed file it reads. */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { APP_ROUTES, decoded, isDocsPath, readRedirects, redirectOf } from "./site-routes.mjs"

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
const committed = readRedirects(read("public/_redirects"))

test("a rule keeps its line, and comments and blank lines are not rules", () => {
  assert.deepEqual(readRedirects("# comment\n\n/old  /new/  301\n/away https://example.com/x\n"), [
    { source: "/old", destination: "/new/", line: 3 },
    { source: "/away", destination: "https://example.com/x", line: 4 }
  ])
})

test("a rule answers its exact path, and the first of two wins", () => {
  const rules = readRedirects("/old /new/#a 301\n/old /other/ 301\n")
  assert.equal(redirectOf(rules, "/old")?.href, "https://smithers.sh/new/#a")
  for (const path of ["/old/", "/older", "/"]) assert.equal(redirectOf(rules, path), undefined, path)
})

test("anything but a literal path to a literal path fails by line", () => {
  for (const rule of [
    "/api/* /docs/api/:splat 301",
    "/users/:id /docs/ 301",
    "//evil.example/ /docs/ 301",
    "/old?x=1 /docs/ 301",
    "/old#a /docs/ 301",
    "/%ZZ /docs/ 301",
    "old /docs/ 301",
    "/old //evil.example/ 301",
    "/old http://example.com/ 301",
    "/old docs/ 301",
    "/old",
    "/old /docs/ 200",
    "/old /docs/ 301 Country=us"
  ]) {
    assert.throws(() => readRedirects(`/fine /docs/ 301\n${rule}\n`), /^Error: _redirects:2: unsupported redirect/, rule)
  }
})

test("Cloudflare refuses more than 2,000 rules, so the reader does", () => {
  const rules = (count) => Array.from({ length: count }, (_, index) => `/old${index} /docs/ 301`).join("\n")
  assert.equal(readRedirects(rules(2000)).length, 2000)
  assert.throws(() => readRedirects(rules(2001)), /2001 rules exceed Cloudflare's 2,000 limit/)
})

test("a malformed percent escape decodes to nothing", () => {
  assert.equal(decoded("/a%20b"), "/a b")
  assert.equal(decoded("/%ZZ"), undefined)
})

test("every committed rule has a source production sends to this site, in both slash forms, once", () => {
  const sources = committed.map(({ source }) => source)
  assert.deepEqual(sources.filter((source) => !isDocsPath(source)), [])
  assert.deepEqual(sources.filter((source, index) => sources.indexOf(source) !== index), [])
  const slashed = new Set(sources)
  assert.deepEqual(sources.filter((source) => !slashed.has(source.endsWith("/") ? source.slice(0, -1) : `${source}/`)), [])
})

test("every captured Mintlify URL the build must keep is one production sends to this site", () => {
  const { paths } = JSON.parse(read("src/data/mintlify-paths.json"))
  assert.ok(paths.length > 0)
  assert.deepEqual(paths.filter((path) => !isDocsPath(path)), [])
})

test("no page of the app is also a path of this site", () => {
  assert.deepEqual(APP_ROUTES.filter(isDocsPath), [])
})
