#!/usr/bin/env node
/** Signal: a change digest that keeps what it read. See README.md. */
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { auditIssue } from "./src/audit.mjs"
import { compare, derive, goneAfter, idsOf, isLook, VERSION } from "./src/edition.mjs"
import { parseSource } from "./src/feed.mjs"
import { elsewhere, get, getPage } from "./src/net.mjs"
import { checkPicks } from "./src/picks.mjs"
import { writeSite } from "./src/site.mjs"
import { atomic, openStore } from "./src/store.mjs"
import { clean, renderText } from "./src/term.mjs"
import { sha256 } from "./src/text.mjs"
import { discover, readWatch } from "./src/watch.mjs"

const HELP = `signal              read every source, publish an edition, print it
signal add <url>    watch a repository, feed or page
signal look         read every source now
signal edition      publish what changed since the last edition
signal read [id]    print an edition
signal edition --preview
                    show the next edition without publishing it
signal edition --picks <file>
                    publish it with chosen entries and quotes first
signal correct <id> <text>
                    publish a dated correction to an edition
signal verify [id]  rebuild an edition from its snapshots and compare
signal site <dir>   write the website
signal audit <file> check an issue published before December 2026

--dir <dir>    where the record lives (default .signal)
--watch <file> the watch list (default signal.json, else the built-in list)
--all          print every entry        --json  print JSON`

class Usage extends Error {}

const options = {
  dir: { type: "string", default: ".signal" }, watch: { type: "string" }, picks: { type: "string" },
  legacy: { type: "string" }, url: { type: "string" },
  preview: { type: "boolean", default: false }, all: { type: "boolean", default: false }, json: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false }
}

const HERE = dirname(fileURLToPath(import.meta.url))

export const main = async (argv, io = {}) => {
  const out = io.out ?? ((text) => process.stdout.write(text + "\n"))
  const err = io.err ?? ((text) => process.stderr.write(text + "\n"))
  const now = io.now ?? (() => new Date())
  const fetcher = io.get ?? get
  const reader = (source) => source.kind === "page" ? (url, options) => getPage(url, options, fetcher) : fetcher
  let parsed
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true })
  } catch (error) {
    throw new Usage(error.message)
  }
  const { values, positionals: [verb = "run", ...rest] } = parsed
  if (values.help || verb === "help") return out(HELP), 0
  const limit = { run: 0, add: 1, look: 0, edition: 0, read: 1, verify: 1, correct: 2, site: 1, audit: 1 }[verb]
  if (limit === undefined) throw new Usage(`no command "${verb}"`)
  if (rest.length > limit) throw new Usage(`unexpected "${rest[limit]}"`)
  if (values.json && ["add", "correct", "verify", "site"].includes(verb)) throw new Usage(`signal ${verb} does not print JSON`)
  if (verb === "correct" && rest.length < 2) throw new Usage("signal correct needs an edition and what was wrong")
  if (["add", "site", "audit"].includes(verb) && rest.length === 0) throw new Usage(`signal ${verb} needs an argument`)

  const store = openStore(resolve(values.dir))
  const editions = join(store.dir, "editions")
  const own = resolve(values.watch ?? "signal.json")
  const builtin = join(HERE, "watch.json")
  const watch = () => {
    if (existsSync(own)) return readWatch(readFileSync(own, "utf8"), own)
    if (values.watch !== undefined) throw new Error(`${own} does not exist`)
    return readWatch(readFileSync(builtin, "utf8"), builtin)
  }
  const list = () => existsSync(editions) ? readdirSync(editions).filter((n) => /^\d{4}-\d\d-\d\d(-\d+)?\.json$/.test(n)).map((n) => n.slice(0, -5))
    .sort((a, b) => a.slice(0, 10).localeCompare(b.slice(0, 10)) || Number(a.slice(11) || 1) - Number(b.slice(11) || 1)) : []
  const open = (id) => {
    const all = list()
    const name = id ?? all.at(-1)
    if (name === undefined) throw new Error("no edition yet; run signal")
    if (!all.includes(name)) throw new Error(`no edition ${name}; have ${all.slice(-5).join(", ") || "none"}`)
    return JSON.parse(readFileSync(join(editions, `${name}.json`), "utf8"))
  }

  const corrections = join(store.dir, "corrections.json")
  const corrected = () => existsSync(corrections) ? JSON.parse(readFileSync(corrections, "utf8")) : []
  const withCorrections = (edition) => ({ ...edition, corrections: corrected().filter((c) => c.edition === edition.id) })

  const answered = (source, res) => {
    const from = elsewhere(source.url, res.url)
    return from === null ? {} : { answered: from }
  }

  const look = async () => {
    const { sources } = watch()
    const records = store.records().filter(isLook)
    const at = now().toISOString()
    const latest = records.at(-1)?.at
    if (latest !== undefined && at < latest) throw new Error(`the clock reads ${at}, before the last look at ${latest}; correct it and run again`)
    const results = new Array(sources.length)
    let next = 0
    const worker = async () => {
      for (let i = next++; i < sources.length; i = next++) {
        const source = sources[i]
        const last = records.findLast((r) => r.source.id === source.id && r.source.url === source.url && r.source.kind === source.kind && r.status !== "failed")
        try {
          const res = await reader(source)(source.url, { etag: last?.etag, modified: last?.modified })
          if (res.status === 304 && last !== undefined) {
            results[i] = { at, source, status: "same", http: 304, etag: last.etag, modified: last.modified, snapshot: last.snapshot, ...answered(source, res) }
            continue
          }
          if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
          const items = parseSource(source, res.body.toString("utf8"))
          const snapshot = store.keep(res.body)
          results[i] = { at, source, status: snapshot === last?.snapshot ? "same" : "read", http: 200, etag: res.etag, modified: res.modified, snapshot, ...answered(source, res) }
          if (results[i].status === "read") {
            const mine = records.filter((r) => r.source.id === source.id && r.source.url === source.url && r.source.kind === source.kind)
            const known = new Set(mine.flatMap((r) => r.fresh ?? []))
            const gone = new Set(mine.findLast((r) => r.gone !== undefined)?.gone)
            results[i].fresh = [...new Set(items.flatMap(idsOf))].filter((id) => !known.has(id))
            results[i].gone = last === undefined ? [] : [...goneAfter(gone, compare(parseSource(last.source, store.snapshot(last.snapshot)), items, known, gone))]
          }
        } catch (error) {
          results[i] = { at, source, status: "failed", error: String(error.cause?.message ?? error.message ?? error).split("\n")[0].slice(0, 200) }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, sources.length) }, worker))
    store.append(results)
    return results
  }

  const publish = (picksPath) => {
    const records = store.records()
    const all = list()
    const previous = all.length === 0 ? null : open()
    const from = previous === null ? -1 : records.findIndex((r) => r.id === previous.record.to)
    if (previous !== null && from === -1) throw new Error(`edition ${previous.id} is not from this record`)
    const to = records.findLastIndex(isLook)
    if (to <= from) throw new Error(to === -1 ? "nothing read yet; run signal look" : `nothing read since edition ${previous.id}; run signal look`)
    const day = records[to].at.slice(0, 10)
    const same = all.filter((id) => id.startsWith(day)).length
    const edition = derive({ records, from, to, snapshot: store.snapshot, id: same === 0 ? day : `${day}-${same + 1}` })
    const { picks, errors } = picksPath === undefined ? { picks: [], errors: [] }
      : checkPicks(JSON.parse(readFileSync(picksPath, "utf8")), edition, records, store.snapshot)
    if (errors.length > 0) return { errors }
    const { title, about } = watch()
    const full = { ...edition, title, about, picks }
    if (values.preview) return { edition: full, errors: [] }
    mkdirSync(editions, { recursive: true })
    const text = JSON.stringify(full, null, 1) + "\n"
    // Sealed first: if the file is never written, the next run covers the same looks again.
    store.append([{ at: now().toISOString(), edition: full.id, sha256: sha256(text) }])
    atomic(join(editions, `${full.id}.json`), text)
    return { edition: full, errors: [] }
  }

  const show = (edition) => out(values.json ? JSON.stringify(edition, null, 1) : renderText(edition, {
    color: process.stdout.isTTY === true && !process.env.NO_COLOR && io.out === undefined,
    width: Math.max(40, Math.min(100, process.stdout.columns ?? 80)), full: values.all
  }))
  const refuse = (errors) => {
    for (const reason of errors) err(clean(reason))
    return 1
  }
  const locked = async (work) => {
    const release = store.lock()
    try {
      return await work()
    } finally {
      release()
    }
  }

  switch (verb) {
    case "run":
      return await locked(async () => {
        const results = await look()
        const { edition, errors } = publish(values.picks)
        if (errors.length > 0) return refuse(errors)
        show(edition)
        return results.every((r) => r.status === "failed") ? 1 : 0
      })
    case "look":
      return await locked(async () => {
        const results = await look()
        if (values.json) out(JSON.stringify(results.map(({ source, status, error }) => ({ source: source.id, status, ...(error === undefined ? {} : { error }) })), null, 1))
        else for (const r of results) out(`${r.status === "failed" ? "not read" : r.status === "same" ? "no change" : "read"}`.padEnd(11) + clean(r.source.name + (r.error ? `  ${r.error}` : "")))
        return results.every((r) => r.status === "failed") ? 1 : 0
      })
    case "edition":
      return await locked(async () => {
        const { edition, errors } = publish(values.picks)
        if (errors.length > 0) return refuse(errors)
        show(edition)
        return 0
      })
    case "read":
      return show(withCorrections(open(rest[0]))), 0
    case "verify": {
      const edition = open(rest[0])
      const records = store.records()
      const from = edition.record.from === null ? -1 : records.findIndex((r) => r.id === edition.record.from)
      const to = records.findIndex((r) => r.id === edition.record.to)
      if (to === -1 || (edition.record.from !== null && from === -1)) throw new Error(`edition ${edition.id} is not from this record`)
      if (edition.version !== VERSION) throw new Error(`edition ${edition.id} was made by rules ${edition.version}; this program has rules ${VERSION} and cannot rebuild it`)
      const { title, about, picks, ...facts } = edition
      const seal = records.findLast((r) => r.edition === edition.id)
      const again = derive({ records, from, to, snapshot: store.snapshot, id: edition.id })
      const wrong = Object.keys(again).filter((key) => !isDeepStrictEqual(again[key], facts[key]))
      const checked = checkPicks({ picks }, edition, records, store.snapshot)
      if (wrong.length > 0) return err(`Edition ${edition.id} does not match its record: ${wrong.join(", ")}`), 1
      if (checked.errors.length > 0) return refuse(checked.errors)
      if (seal?.sha256 !== sha256(readFileSync(join(editions, `${edition.id}.json`)))) return err(`Edition ${edition.id} was altered after publishing.`), 1
      out(`Edition ${edition.id} matches its record: ${edition.entries.length} entries, ${new Set(edition.entries.map((e) => e.snapshot)).size} snapshots, ${records.slice(from + 1, to + 1).filter(isLook).length} looks.`)
      return 0
    }
    case "add":
      return await locked(async () => {
        const current = existsSync(own) ? JSON.parse(readFileSync(own, "utf8")) : { title: "Signal", about: "", sources: [] }
        if (existsSync(own)) readWatch(readFileSync(own, "utf8"), own)
        const { source, items, asked, from } = await discover(rest[0], fetcher, new Set(current.sources.map((s) => s.id)))
        const twin = current.sources.find((s) => s.url === source.url || s.url === asked)
        if (twin !== undefined) return out(`Already watching ${twin.name}.${from === null || twin.url === source.url ? "" : ` It has moved to ${from}; change its "url" in ${own}`}`), 0
        atomic(own, JSON.stringify({ ...current, sources: [...current.sources, source] }, null, 2) + "\n")
        if (from !== null) out(`${rest[0]} has moved to ${from}.`)
        out(`Watching ${source.name}: ${source.kind === "page" ? "the page text" : `${items} ${items === 1 ? "item" : "items"} in its feed`}. Saved in ${own}`)
        if (current.sources.length === 0) out("Signal now reads this list and not the built-in one.")
        return 0
      })
    case "correct":
      return await locked(async () => {
        const text = rest[1].trim()
        if (text === "" || text.length > 500) throw new Usage("a correction has 1 to 500 characters")
        const edition = open(rest[0])
        atomic(corrections, JSON.stringify([...corrected(), { edition: edition.id, at: now().toISOString(), text }], null, 1) + "\n")
        out(`Corrected ${edition.id}. Run signal site to publish it.`)
        return 0
      })
    case "site": {
      const ids = list()
      if (ids.length === 0) throw new Error("no edition yet; run signal")
      const files = writeSite(resolve(rest[0]), ids.map((id) => withCorrections(open(id))), { url: values.url, legacy: values.legacy, records: store.records() })
      out(`Wrote ${files} files to ${resolve(rest[0])}`)
      return 0
    }
    case "audit": {
      const found = auditIssue(JSON.parse(readFileSync(rest[0], "utf8")))
      if (values.json) out(JSON.stringify(found, null, 1))
      else for (const f of found) out(`${f.rule.padEnd(24)}${f.where}  ${f.detail}`)
      return found.length === 0 ? 0 : 1
    }
  }
}

if (process.argv[1] !== undefined && import.meta.filename === (await import("node:fs")).realpathSync(process.argv[1])) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`signal: ${clean(error.message)}\n${error instanceof Usage ? `\n${HELP}\n` : ""}`)
    process.exitCode = error instanceof Usage ? 2 : 1
  }
}
