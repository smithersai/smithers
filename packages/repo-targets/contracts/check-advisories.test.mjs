import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { parse } from "yaml"
import { accepted, advisoriesFor, advisoryProblems, lockedPackages, lockfiles } from "./check-advisories.mjs"
import { repoRoot } from "../scripts/workspace-root.mjs"

const locks = {
  "pnpm-lock.yaml": `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      left:
        version: 9.9.9
packages:

  '@acme/tool@1.2.3':
    resolution: {integrity: sha512-a}

  left@2.0.0-rc.1:
    resolution: {integrity: sha512-b}

  local@file:patches/local.tgz:
    resolution: {integrity: sha512-c}

snapshots:

  snapshot-only@3.0.0:
    dependencies: {}
`,
  "bun.lock": `{
  "workspaces": { "": { "dependencies": { "left": "2.0.0" } } },
  "packages": {
    "left": ["left@2.0.0-rc.1", "", {}, "sha512-b"],
    "tool/left": ["left@1.0.0", "", {}, "sha512-d"],
    "member": ["member@workspace:packages/member"],
  }
}`,
  "packages/smithers/scripts/install-terminal.lock.json": `{
  "packages": {
    "": { "dependencies": { "left": "9.9.9" } },
    "node_modules/@acme/host": {
      "version": "3.0.0"
    },
    "node_modules/@acme/host/node_modules/left": {
      "version": "1.0.0"
    },
    "node_modules/linked": {
      "resolved": "node_modules/@acme/host/unused",
      "link": true
    }
  }
}`,
  "Cargo.lock": `[[package]]
name = "gix"
version = "0.89.0"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "smithers-ffi"
version = "0.0.0"

[[package]]
name = "fork"
version = "1.0.0"
source = "git+https://example.com/fork#abc"
`
}

test("each registry version in the lockfiles is read once, and nothing else is", () => {
  assert.deepEqual(lockedPackages(locks), [
    { ecosystem: "npm", name: "@acme/tool", version: "1.2.3" },
    { ecosystem: "npm", name: "left", version: "2.0.0-rc.1" },
    { ecosystem: "npm", name: "left", version: "1.0.0" },
    { ecosystem: "npm", name: "@acme/host", version: "3.0.0" },
    { ecosystem: "crates.io", name: "gix", version: "0.89.0" }
  ])
})

test("a lockfile the reader finds nothing in is a failure, not an empty pass", () => {
  for (const file of lockfiles) {
    assert.throws(() => lockedPackages({ ...locks, [file]: "" }), new RegExp(`${file} names no registry package`))
  }
})

test("the repository's own lockfiles are read, in agreement with a parse of pnpm's and npm's", () => {
  const real = Object.fromEntries(lockfiles.map((file) => [file, readFileSync(join(repoRoot, file), "utf8")]))
  const read = new Set(lockedPackages(real).map(({ name, version }) => `${name}@${version}`))
  const missed = Object.keys(parse(real["pnpm-lock.yaml"]).packages)
    .filter((key) => /@\d/.test(key) && !read.has(key.replace(/\(.*$/, "")))
  assert.deepEqual(missed, [])
  const terminal = Object.entries(JSON.parse(real["packages/smithers/scripts/install-terminal.lock.json"]).packages)
    .filter(([path, { version }]) => path !== "" && version !== undefined)
    .map(([path, { name, version }]) => `${name ?? path.split("node_modules/").at(-1)}@${version}`)
  assert.ok(terminal.length > 0)
  assert.deepEqual(terminal.filter((key) => !read.has(key)), [])
  assert.ok(read.has("effect@4.1.1"))
})

test("malware is refused whatever is accepted; critical and high need an unexpired entry", () => {
  const record = (id, severity) => ({ id, severity, versions: ["left@1.0.0"] })
  const allowed = [
    { id: "MAL-1", until: "2099-01-01", reason: "never" },
    { id: "GHSA-kept", until: "2027-01-31", reason: "upgrade" }
  ]
  const problems = (records, today = "2027-01-31") => advisoryProblems(records, today, allowed)
  assert.deepEqual(problems([record("MAL-1", undefined)]), [
    "left@1.0.0: MAL-1 is malware; remove it, and treat a machine that installed it as compromised"
  ])
  for (const severity of ["CRITICAL", "HIGH"]) {
    assert.deepEqual(problems([record("GHSA-new", severity)]), [
      `left@1.0.0: GHSA-new is ${severity.toLowerCase()}; upgrade it, or accept it until a date in check-advisories.mjs`
    ])
    assert.deepEqual(problems([record("GHSA-kept", severity)]), [])
    assert.deepEqual(problems([record("GHSA-kept", severity)], "2027-02-01"), [
      "left@1.0.0: GHSA-kept was accepted until 2027-01-31; upgrade it"
    ])
  }
  for (const severity of ["MODERATE", "LOW", undefined]) assert.deepEqual(problems([record("GHSA-new", severity)]), [])
})

test("every accepted record has a date and a reason, and none is malware", () => {
  assert.equal(new Set(accepted.map(({ id }) => id)).size, accepted.length)
  for (const { id, until, reason } of accepted) {
    assert.match(id, /^(GHSA|RUSTSEC)-/)
    assert.equal(new Date(`${until}T00:00:00Z`).toISOString().slice(0, 10), until)
    assert.ok(reason.length > 0, id)
  }
})

/** A real HTTP server that answers as OSV does, or as `answer` says. */
const osv = async (t, answer) => {
  const seen = []
  const server = createServer(async (incoming, outgoing) => {
    let body = ""
    for await (const chunk of incoming) body += chunk
    const query = body === "" ? undefined : JSON.parse(body)
    seen.push({ url: incoming.url, query })
    const { status = 200, json } = answer(incoming.url, query)
    outgoing.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json))
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => server.close())
  return { api: `http://127.0.0.1:${server.address().port}`, seen }
}
const left = { ecosystem: "npm", name: "left", version: "1.0.0" }
const tool = { ecosystem: "npm", name: "@acme/tool", version: "1.2.3" }

test("records are collected across pages and packages, and a withdrawn one is dropped", async (t) => {
  const { api, seen } = await osv(t, (url, query) => {
    if (url === "/v1/querybatch") {
      return {
        json: {
          results: query.queries.map(({ package: { name }, page_token: token }) =>
            name === "@acme/tool" ? { vulns: [{ id: "GHSA-shared" }] }
            : token === undefined ? { vulns: [{ id: "GHSA-shared" }], next_page_token: "two" }
            : { vulns: [{ id: "MAL-7" }, { id: "GHSA-gone" }] })
        }
      }
    }
    return {
      json: url.endsWith("GHSA-gone") ? { withdrawn: "2026-01-01T00:00:00Z", database_specific: { severity: "HIGH" } }
        : url.endsWith("MAL-7") ? {} : { database_specific: { severity: "HIGH" } }
    }
  })
  assert.deepEqual(await advisoriesFor([left, tool], api), [
    { id: "GHSA-shared", versions: ["left@1.0.0", "@acme/tool@1.2.3"], severity: "HIGH", withdrawn: false },
    { id: "MAL-7", versions: ["left@1.0.0"], severity: undefined, withdrawn: false }
  ])
  assert.deepEqual(seen[1].query.queries, [
    { package: { ecosystem: "npm", name: "left" }, version: "1.0.0", page_token: "two" }
  ])
})

test("an OSV error or a short answer fails the gate instead of passing it", async (t) => {
  const down = await osv(t, () => ({ status: 503, json: {} }))
  await assert.rejects(advisoriesFor([left], down.api), /OSV answered 503/)
  const short = await osv(t, () => ({ json: { results: [{}] } }))
  await assert.rejects(advisoriesFor([left, tool], short.api), /OSV answered 1 of 2 queries/)
  const empty = await osv(t, () => ({ json: {} }))
  await assert.rejects(advisoriesFor([left], empty.api), /OSV answered undefined of 1 queries/)
  const record = await osv(t, (url) => url === "/v1/querybatch" ? { json: { results: [{ vulns: [{ id: "GHSA-1" }] }] } } : { status: 500, json: {} })
  await assert.rejects(advisoriesFor([left], record.api), /OSV answered 500/)
})

test("the workflow runs the gate daily and on every lockfile change, before any install", () => {
  const workflow = parse(readFileSync(join(repoRoot, ".github/workflows/advisories.yml"), "utf8"))
  assert.equal(workflow.on.schedule.length, 1)
  for (const event of ["push", "pull_request"]) {
    for (const file of lockfiles) assert.ok(workflow.on[event].paths.includes(file), `${event}: ${file}`)
  }
  assert.deepEqual(workflow.permissions, { contents: "read" })
  const runs = Object.values(workflow.jobs).flatMap((job) => job.steps).flatMap((step) => step.run ?? [])
  assert.deepEqual(runs, ["node packages/repo-targets/contracts/check-advisories.mjs"])
})
