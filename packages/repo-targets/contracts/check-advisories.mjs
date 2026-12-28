/**
 * Fails when a lockfile pins a version that OSV lists as malware, or one with a
 * critical or high advisory nobody has accepted.
 *
 * `--frozen-lockfile` proves an install matches the lock, never that the lock is
 * safe: `@dprint/darwin-x64@0.67.1` was named as malware on 2026-12-21 and
 * `main` kept installing it for a week. An advisory arrives after the version
 * it names, so `.github/workflows/advisories.yml` runs this daily as well as on
 * every lockfile change.
 *
 * It reads the workspace's three lockfiles and the one the terminal installer
 * hands to users as text, so it needs no install. An install is what a malware record must stop. The request holds
 * public package names and versions only.
 *
 * It fails closed: a lockfile it reads no package from, an OSV error and a
 * partial answer are all failures.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { isMain, repoRoot } from "../scripts/workspace-root.mjs"

/**
 * The critical and high records `main` carries, each until a date. After it the
 * gate fails again. Remove an entry when its upgrade lands. A malware record
 * cannot be accepted.
 */
export const accepted = [
  { id: "GHSA-ghv9-86vm-4v8m", until: "2027-01-31", reason: "cross-spawn 7.0.6 through eslint, execa and the MCP SDK; fixed in 7.1.0" },
  { id: "GHSA-m6qr-m48x-3xhh", until: "2027-01-31", reason: "cross-spawn 7.0.6; fixed in 7.1.0" },
  { id: "GHSA-w3gc-668g-rf8f", until: "2027-01-31", reason: "cross-spawn 7.0.6; fixed in 7.1.1" },
  { id: "GHSA-pqg4-j6r4-53mv", until: "2027-01-31", reason: "shell-quote 1.9.0 through react-devtools-core; fixed in 1.11.0" },
  { id: "GHSA-37g9-w4hg-h9qr", until: "2027-01-31", reason: "ws 7.5.13 and 8.22.0 through react-devtools-core and happy-dom; fixed in 7.5.14 and 8.23.0" },
  { id: "GHSA-27r3-jxmh-p828", until: "2027-01-31", reason: "body-parser 2.3.0 through express; fixed in 2.4.0" },
  { id: "GHSA-wc8c-qw6v-h7f6", until: "2027-01-31", reason: "@hono/node-server 1.19.9 through the MCP SDK; fixed in 1.19.10" },
  { id: "GHSA-c475-qrg2-pj4r", until: "2027-01-31", reason: "basic-ftp 5.3.1 through get-uri; fixed in 6.2.1" },
  { id: "GHSA-6j4f-fj2g-mc7p", until: "2027-01-31", reason: "brace-expansion 1.1.18 and 5.0.9 through minimatch; fixed in 1.1.19 and 5.0.10" },
  { id: "GHSA-qhr7-859c-m2p7", until: "2027-01-31", reason: "brace-expansion 1.1.18 and 5.0.9 through minimatch; fixed in 1.1.20 and 5.0.11" },
  { id: "GHSA-hrxw-jjj6-2g2j", until: "2027-01-31", reason: "dompurify 3.4.14 through Milkdown; fixed in 3.5.0" },
  { id: "GHSA-42h4-gpjh-8xhf", until: "2027-01-31", reason: "domutils 3.2.2 through css-select; fixed in 4.1.0" },
  { id: "GHSA-67qx-9g9r-35qr", until: "2027-01-31", reason: "domutils 3.2.2 through css-select; fixed in 4.1.0" },
  { id: "GHSA-mc5p-3gj7-h877", until: "2027-01-31", reason: "es-toolkit 1.52.0 through recharts; fixed in 1.53.1" },
  { id: "GHSA-2m3w-6mh6-8j3w", until: "2027-01-31", reason: "papaparse 5.7.0 through just-bash; fixed in 5.7.1" },
  { id: "GHSA-wp8c-jm64-5g84", until: "2027-01-31", reason: "parse5 7.3.0; fixed in 8.1.1" },
  { id: "GHSA-q54r-jf2p-rfr2", until: "2027-01-31", reason: "gix 0.89.0 in smithers-ffi and jj-lib; fixed in 0.90.0" }
]

const section = (text, from, to) => {
  const start = text.indexOf(`\n${from}:\n`)
  const end = text.indexOf(`\n${to}:\n`, start)
  return start < 0 ? "" : text.slice(start, end < 0 ? undefined : end)
}

const readers = {
  "pnpm-lock.yaml": {
    ecosystem: "npm",
    read: (text) => section(text, "packages", "snapshots").matchAll(/^ {2}'?(@?[^@'\s]+)@(\d[^'(:\s]*)'?:$/gm)
  },
  "bun.lock": { ecosystem: "npm", read: (text) => text.matchAll(/": \["(@?[^@"]+)@(\d[^"]*)"/g) },
  "packages/smithers/scripts/install-terminal.lock.json": {
    ecosystem: "npm",
    read: (text) => text.matchAll(/node_modules\/((?:@[^/"]+\/)?[^/"]+)": \{\s+"version": "([^"]+)"/g)
  },
  "Cargo.lock": {
    ecosystem: "crates.io",
    read: (text) => text.matchAll(/^name = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry\+/gm)
  }
}

/** The lockfiles {@link lockedPackages} reads. */
export const lockfiles = Object.keys(readers)

/** Every registry package version `locks` (lockfile name to text) pins, each once. */
export const lockedPackages = (locks) => {
  const packages = new Map()
  for (const [file, { ecosystem, read }] of Object.entries(readers)) {
    const found = [...read(locks[file])]
    if (found.length === 0) throw new Error(`${file} names no registry package; its format changed`)
    for (const [, name, version] of found) packages.set(`${ecosystem}:${name}@${version}`, { ecosystem, name, version })
  }
  return [...packages.values()]
}

const request = async (url, body) => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(60_000),
    ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  })
  if (!response.ok) throw new Error(`OSV answered ${response.status} for ${url}`)
  return response.json()
}

const chunks = (items, size) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))

/** Every OSV record that names one of `packages`: its id, severity and the locked versions it covers. */
export const advisoriesFor = async (packages, api = "https://api.osv.dev") => {
  const covered = new Map()
  let pending = packages.map((entry) => ({ entry, token: undefined }))
  while (pending.length > 0) {
    const pages = await Promise.all(chunks(pending, 500).map(async (page) => {
      const { results } = await request(`${api}/v1/querybatch`, {
        queries: page.map(({ entry: { ecosystem, name, version }, token }) => ({
          package: { ecosystem, name },
          version,
          ...(token === undefined ? {} : { page_token: token })
        }))
      })
      if (results?.length !== page.length) throw new Error(`OSV answered ${results?.length} of ${page.length} queries`)
      return page.map(({ entry }, index) => ({ entry, vulns: results[index].vulns ?? [], token: results[index].next_page_token }))
    }))
    pending = pages.flat().filter(({ token }) => token)
    for (const { entry, vulns } of pages.flat()) {
      for (const { id } of vulns) covered.set(id, [...covered.get(id) ?? [], `${entry.name}@${entry.version}`])
    }
  }
  const records = []
  for (const batch of chunks([...covered], 16)) {
    records.push(...await Promise.all(batch.map(async ([id, versions]) => {
      const record = await request(`${api}/v1/vulns/${encodeURIComponent(id)}`)
      return { id, versions, severity: record.database_specific?.severity, withdrawn: record.withdrawn !== undefined }
    })))
  }
  return records.filter(({ withdrawn }) => !withdrawn)
}

/** What the gate refuses in `records` on `today` (`YYYY-MM-DD`), one line each. */
export const advisoryProblems = (records, today, allowed = accepted) => {
  const until = new Map(allowed.map((entry) => [entry.id, entry.until]))
  return records.flatMap(({ id, severity, versions }) => {
    const where = `${versions.join(", ")}: ${id}`
    if (id.startsWith("MAL-")) return [`${where} is malware; remove it, and treat a machine that installed it as compromised`]
    if (severity !== "CRITICAL" && severity !== "HIGH") return []
    if (!until.has(id)) return [`${where} is ${severity.toLowerCase()}; upgrade it, or accept it until a date in check-advisories.mjs`]
    return until.get(id) < today ? [`${where} was accepted until ${until.get(id)}; upgrade it`] : []
  })
}

if (isMain(import.meta)) {
  const locks = Object.fromEntries(lockfiles.map((file) => [file, readFileSync(resolve(repoRoot, file), "utf8")]))
  const packages = lockedPackages(locks)
  const records = await advisoriesFor(packages)
  const problems = advisoryProblems(records, new Date().toISOString().slice(0, 10))
  for (const problem of problems) process.stderr.write(`${problem}\n`)
  const stale = accepted.filter(({ id }) => !records.some((record) => record.id === id)).map(({ id }) => id)
  if (stale.length > 0) process.stdout.write(`accepted but no longer locked: ${stale.join(", ")}\n`)
  process.stdout.write(`${packages.length} locked versions, ${records.length} OSV records, ${problems.length} refused\n`)
  if (problems.length > 0) process.exitCode = 1
}
