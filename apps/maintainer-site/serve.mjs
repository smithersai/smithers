#!/usr/bin/env node
// Serves the maintainer site and Will's decision queue on 127.0.0.1.
//
//   node apps/maintainer-site/serve.mjs        # http://localhost:4747/queue
//
// The curator writes queue/queue.json and queue/coverage.json, each by an atomic rename; this server only
// appends to queue/answers.jsonl, one fsynced line per answer, and never rewrites it.
//
// Environment: MAINTAINER_WRITE_TOKEN (none: read-only), PORT (4747), QUEUE_DIR (./queue), MAINTAINER_SITE_REPO (the repository root),
// MAINTAINER_SITE_GIFS (~/Desktop/smithers-mvp/gifs), MAINTAINER_SITE_VIDEOS (~/Desktop/smithers-mvp/videos),
// MAINTAINER_SITE_OUT (~/Desktop/smithers-maintainer).
import { closeSync, createReadStream, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, watch, writeSync } from "node:fs"
import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { execFileSync } from "node:child_process"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { renderMarkdown, safeUrl } from "./markdown.mjs"
import { OUTLINE_EXT, outlineOf } from "./outline.mjs"

const here = dirname(fileURLToPath(import.meta.url))

export const ACTIONS = ["option", "approve", "changes", "later", "undo"]
export const SNOOZE_MS = 24 * 60 * 60 * 1000
const DONE_ACTIONS = new Set(["option", "approve", "changes"])
const MAX_BODY = 256 * 1024
// The fields that name one version of a queued item. An answer names the version Will saw.
export const VERSION_FIELDS = ["revision", "commit", "addedAt"]
const MAX_FILE = 64 * 1024 * 1024
// Rendering is synchronous, about a second at this size; CHANGELOG.md, the largest file here, is 5 MB.
const MAX_MARKDOWN = 8 * 1024 * 1024

// ---------------------------------------------------------------------------------------------------------
// Files: read-only, inside the allowed roots, never secrets.

import { resolveFile, refusalFor } from "./checked-file.mjs"
export { resolveFile, refusalFor }
const TYPES = {
  ".gif": "image/gif",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
}
const isBinary = (buffer) => buffer.subarray(0, 8192).includes(0)

// ---------------------------------------------------------------------------------------------------------
// The queue: queue.json as the curator wrote it, minus what answers.jsonl hides.

export function readAnswers(file) {
  if (!existsSync(file)) return []
  const answers = []
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue
    try {
      const answer = JSON.parse(line)
      if (answer && typeof answer.itemId === "string" && ACTIONS.includes(answer.action)) {
        // Existing append-only journals predate receipts. The ordinal distinguishes even identical lines.
        answer.answerId ??= `legacy-${hash(JSON.stringify([answers.length, line]))}`
        answers.push(answer)
      }
    } catch {
      // A torn last line from a crash is skipped; the next append starts on a fresh line.
    }
  }
  return answers
}

// Replays answers in order. Each item keeps a stack; `undo` pops the latest answer to it.
export function replay(answers) {
  const stacks = new Map()
  for (const answer of answers) {
    const stack = stacks.get(answer.itemId) ?? []
    if (answer.action === "undo") {
      if (!answer.undoes || stack.at(-1)?.answerId === answer.undoes) stack.pop()
    } else stack.push(answer)
    stacks.set(answer.itemId, stack)
  }
  // `last` is the newest answer still standing, whichever item it belongs to: what `u` undoes next.
  let last = null
  for (const stack of stacks.values()) for (const answer of stack) if (!last || answer.at >= last.at) last = answer
  return { stacks, last }
}

// An answered item stays hidden until the curator re-adds it (a newer addedAt); `later` hides it for 24 hours.
export function isHidden(item, stacks, now) {
  const top = stacks.get(item.id)?.at(-1)
  if (!top || (top.digest && top.digest !== item.digest)) return false
  const at = Date.parse(top.at)
  // Explicit generations survive clock skew; historical records use their save time.
  if (item.addedAt && (top.addedAt ? item.addedAt !== top.addedAt : Date.parse(item.addedAt) > at)) return false
  if (top.action === "later") return now - at < SNOOZE_MS
  return true
}

// "src/a.ts:3-9" names lines 3 to 9 of a file, as `{ path, from, to }` does.
const fileEntry = (file) => {
  if (typeof file !== "string") return file
  const [, path, from, to] = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/s.exec(file)
  return from ? { path, from: Number(from), to: Number(to ?? from) } : { path }
}

const optionKeys = (item) => (item.options ?? []).map((option, index) => String(option.key ?? index + 1))

// One item as the page reads it. Throws the reason when the page could not show it.
function readItem(raw) {
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  const hasPath = (value) => isObject(value) && typeof value.path === "string"
  const item = { ...raw }
  if (raw.files != null) item.files = Array.isArray(raw.files) ? raw.files.map(fileEntry) : raw.files
  for (const [name, valid] of Object.entries({ files: hasPath, media: hasPath, links: hasPath, options: isObject }))
    if (item[name] != null && !(Array.isArray(item[name]) && item[name].every(valid))) throw new Error(`malformed ${name}`)
  for (const name of ["before", "after"]) if (item[name] != null && !isObject(item[name])) throw new Error(`malformed ${name}`)
  if (!optionKeys(item).every((key) => /^[1-9]$/.test(key))) throw new Error("option keys must be 1-9")
  item.contextHtml = renderContext(item.context)
  return item
}

function readItems(list) {
  const items = []
  const invalid = []
  for (const raw of Array.isArray(list) ? list : []) {
    const id = typeof raw?.id === "string" ? raw.id : null
    try {
      if (id === null) throw new Error("missing id")
      items.push(readItem(raw))
    } catch (error) {
      invalid.push({ id, error: String(error.message ?? error) })
    }
  }
  items.sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0))
  return { items, invalid }
}

// What the curator may change without asking Will again. Any other field, a new one included, is part of what he reviewed.
const UNREVIEWED = new Set(["priority", "confidence", "area", "contextHtml"])

// The share of code lines Will has reviewed, from the curator's coverage.json: `{ slices: { id: { lines, status } } }`,
// or a precomputed `percent`.
export function coveragePercent(data) {
  let percent = data?.percent ?? null
  if (percent == null && data?.slices && typeof data.slices === "object") {
    let total = 0
    let reviewed = 0
    for (const slice of Object.values(data.slices)) {
      const lines = Number(slice?.lines) || 0
      total += lines
      if (slice?.status === "reviewed" || slice?.status === "approved") reviewed += lines
    }
    percent = total ? (100 * reviewed) / total : null
  }
  return typeof percent === "number" && Number.isFinite(percent) ? Math.round(percent * 10) / 10 : null
}

// The code view's comments, folds and symbols come from TypeScript's parser, loaded on the first outline asked for so
// the server starts without it. It resolves from the workspace root, where `typescript` is a dependency.
let typescript = null
const loadTypeScript = () => (typescript ??= import("typescript").then((module) => module.default ?? module))
const OUTLINE_CACHE = 64

const hash = (value) => createHash("sha256").update(value).digest("hex")
const assetPolicy = { "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data:; form-action 'none'; base-uri 'none'", "X-Content-Type-Options": "nosniff" }
// The queue and site pages: their own scripts only, so markup in a note or an item can never act as Will.
const pagePolicy = { "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" }
const assetType = (file) => {
  const ext = extname(file).toLowerCase()
  if ([".html", ".htm", ".css", ".js", ".mjs", ".svg", ".json", ".gif", ".png", ".jpg", ".jpeg", ".avif", ".webp", ".mp4", ".webm", ".mov", ".m4v"].includes(ext)) return TYPES[ext]
  return "text/plain; charset=utf-8"
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export function startServer(options = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 4747)
  const writeToken = options.writeToken ?? process.env.MAINTAINER_WRITE_TOKEN
  const authorized = (request) => {
    const header = request.headers.authorization ?? ""
    const expected = "Basic " + Buffer.from("maintainer:" + writeToken).toString("base64")
    return Boolean(writeToken) && [expected, "Bearer " + writeToken].some((value) => timingSafeEqual(Buffer.from(hash(header)), Buffer.from(hash(value))))
  }
  const host = "127.0.0.1"
  const repo = resolve(options.repo ?? process.env.MAINTAINER_SITE_REPO ?? resolve(here, "../.."))
  const gifs = resolve(options.gifs ?? process.env.MAINTAINER_SITE_GIFS ?? join(homedir(), "Desktop/smithers-mvp/gifs"))
  const videos = resolve(options.videos ?? process.env.MAINTAINER_SITE_VIDEOS ?? join(homedir(), "Desktop/smithers-mvp/videos"))
  const site = resolve(options.site ?? process.env.MAINTAINER_SITE_OUT ?? join(homedir(), "Desktop/smithers-maintainer"))
  const queueDir = resolve(options.queueDir ?? process.env.QUEUE_DIR ?? join(here, "queue"))
  const clientDir = join(here, "client")
  const now = options.now ?? (() => Date.now())
  const queueFile = join(queueDir, "queue.json")
  const answersFile = join(queueDir, "answers.jsonl")
  const coverageFile = join(queueDir, "coverage.json")
  const readCoverageFile = options.readCoverageFile ?? readFileSync
  // One entry per failed request, unreadable curator file, watcher error and saved answer: names, never content.
  const log = options.log ?? (() => {})
  const reason = (error) => error?.code ?? error?.name ?? "Error"
  mkdirSync(queueDir, { recursive: true })

  // A root's real path is resolved on each use, so a folder created after start (queue/before) still matches.
  const rootOf = (path) => ({
    path,
    get real() {
      try {
        return realpathSync.native(path)
      } catch {
        return path
      }
    },
  })
  // queue/before/<id>/ holds the old recordings and files a verify item compares against; the curator copies them in.
  const roots = [rootOf(repo), rootOf(gifs), rootOf(videos), rootOf(join(queueDir, "before"))]

  // A curator's file, cached by identity, change time, mtime and size. A failed read keeps the last good copy, with the
  // error beside it; an absent file is null without one.
  const curated = (file, read) => {
    let held = { key: "", value: null, error: null }
    return () => {
      let stat
      try {
        stat = statSync(file)
      } catch {
        return { value: null, error: null }
      }
      const key = `${stat.dev}:${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}`
      if (key === held.key) return held
      try {
        held = { key, value: read(file), error: null }
      } catch (error) {
        held = { ...held, key, error: `${basename(file)}: ${error.message ?? error}` }
        log({ event: "file", file: basename(file), error: reason(error) })
      }
      return held
    }
  }
  const queueSource = curated(queueFile, (file) => {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    return { version: parsed.version ?? 1, generatedAt: parsed.generatedAt ?? null, ...readItems(parsed.items) }
  })
  const readQueue = () => {
    const { value, error } = queueSource()
    return { ...(value ?? { version: 1, generatedAt: null, items: [], invalid: [], missing: !error }), error }
  }
  const readCoverage = curated(coverageFile, (file) => JSON.parse(readCoverageFile(file, "utf8")))

  // A slice owns its commit; callers cannot request arbitrary repository history.
  const commitFiles = new Map()
  const recordedFile = (url, path = url.searchParams.get("path")) => {
    const id = url.searchParams.get("slice")
    if (!id) return null
    const item = readQueue().items.find((item) => item.id === id)
    const coverage = readCoverage().value?.slices?.[id]
    const commit = item?.commit || coverage?.commit
    if (url.searchParams.has("expectedCommit") && (!item || commit !== url.searchParams.get("expectedCommit"))) return { status: 409, error: "review changed" }
    if (!commit) return null
    const entries = item?.files ?? coverage?.files ?? []
    if (typeof path !== "string" || !entries.some((file) => fileEntry(file).path === path))
      return { status: 403, error: "file is not in this slice" }
    if (isAbsolute(path) || path.split(/[\\/]/).some((part) => part === ".." || part === ".") || path.includes("\0"))
      return { status: 403, error: "refused path" }
    const refusal = refusalFor(path.split("/"))
    if (refusal) return { status: 403, error: refusal }
    const key = JSON.stringify([commit, path])
    if (commitFiles.has(key)) return { path, body: commitFiles.get(key) }
    try {
      const body = execFileSync("jj", ["--ignore-working-copy", "file", "show", "-r", String(commit), "--", path], { cwd: repo, maxBuffer: MAX_FILE, timeout: options.jjTimeoutMs ?? 10_000, stdio: ["ignore", "pipe", "pipe"] })
      commitFiles.set(key, body)
      if (commitFiles.size > 32) commitFiles.delete(commitFiles.keys().next().value)
      return { path, body }
    } catch { return { status: 404, error: "recorded file unavailable" } }
  }

  const state = () => {
    const queue = readQueue()
    const answers = readAnswers(answersFile)
    const { stacks, last } = replay(answers)
    const at = now()
    const coverage = readCoverage()
    const standing = answers.filter((answer) => stacks.get(answer.itemId)?.includes(answer))
    const reviewed = queue.items.map((item) => withAnswer(reviewedItem(item, coverage.value?.slices), standing))
    const visible = reviewed.filter((item) => !isHidden(item, stacks, at))
    return { queue: { ...queue, items: reviewed }, answers, stacks, last, visible, at, coverage: coverage.value, coverageError: coverage.error }
  }

  // Outlines by real path and the checked descriptor's identity and change times.
  const outlines = new Map()
  const outline = async ({ real, fd, stat }) => {
    if (!OUTLINE_EXT.has(extname(real).toLowerCase())) return { supported: false }
    const key = `${stat.dev}:${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}`
    const held = outlines.get(real)
    if (held?.key === key) return held.outline
    const ts = await loadTypeScript()
    const result = { supported: true, ...outlineOf(ts, readFileSync(fd, "utf8"), real) }
    outlines.delete(real)
    outlines.set(real, { key, outline: result })
    if (outlines.size > OUTLINE_CACHE) outlines.delete(outlines.keys().next().value)
    return result
  }

  const verifies = (ref, standing) => {
    if (!ref) return null
    const hit = standing.findLast((answer) => (`${answer.itemId}@${answer.at}` === ref || answer.at === ref || answer.itemId === ref))
    return hit ? { itemId: hit.itemId, title: hit.title ?? "", action: hit.action, option: hit.option ?? null, text: hit.text ?? "", at: hit.at } : null
  }

  const stats = () => {
    const { queue, stacks, visible, at, coverage } = state()
    const today = new Date(at)
    let doneToday = 0
    for (const stack of stacks.values()) for (const answer of stack) if (DONE_ACTIONS.has(answer.action) && sameDay(new Date(answer.at), today)) doneToday++
    const remaining = {}
    for (const item of visible) remaining[item.kind] = (remaining[item.kind] ?? 0) + 1
    return { doneToday, remaining, total: visible.length, all: queue.items.length, coverage: coveragePercent(coverage) }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Server-sent events: one `queue` event per burst of changes to the queue folder or a new answer.

  const listeners = new Set()
  let pending = null
  let signature = ""
  const emit = () => {
    clearTimeout(pending)
    pending = setTimeout(() => {
      try {
        signature = state().visible.map((item) => item.id).join("\n")
      } catch {}
      const payload = `event: queue\ndata: ${JSON.stringify({ at: new Date(now()).toISOString() })}\n\n`
      for (const response of listeners) response.write(payload)
    }, 40)
  }
  const watcher = watch(queueDir, (_event, name) => {
    if (!name || ["queue.json", "answers.jsonl", "coverage.json"].includes(String(name))) emit()
  })
  watcher.on("error", (error) => log({ event: "watch", target: "queue", error: reason(error) }))
  // A new client build: open pages pick it up between items.
  const clientVersion = () => {
    let version = 0
    for (const name of ["queue.html", "queue.js", "queue.css"])
      try {
        version = Math.max(version, statSync(join(clientDir, name)).mtimeMs)
      } catch {}
    return String(version)
  }
  let clientTimer = null
  const clientWatcher = watch(clientDir, () => {
    clearTimeout(clientTimer)
    clientTimer = setTimeout(() => {
      const payload = `event: client\ndata: ${JSON.stringify({ version: clientVersion() })}\n\n`
      for (const response of listeners) response.write(payload)
    }, 100)
  })
  clientWatcher.on("error", (error) => log({ event: "watch", target: "client", error: reason(error) }))
  // A snooze that expires changes the queue without touching a file.
  const ticker = setInterval(() => {
    try {
      const next = state().visible.map((item) => item.id).join("\n")
      if (next !== signature) emit()
    } catch {}
  }, options.tickMs ?? 30_000)
  const keepAlive = setInterval(() => {
    for (const response of listeners) response.write(": keep-alive\n\n")
  }, 25_000)

  // ---------------------------------------------------------------------------------------------------------
  // HTTP.

  const allowedHosts = () => {
    const actual = server.address()?.port ?? port
    return new Set([`127.0.0.1:${actual}`, `localhost:${actual}`, `[::1]:${actual}`])
  }
  const send = (response, status, body, type = "application/json; charset=utf-8", headers = {}) => {
    const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)
    response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers })
    response.end(data)
  }
  const sendFile = (response, file, extraHeaders = {}) => {
    const ext = extname(file).toLowerCase()
    const body = readFileSync(file)
    const type = TYPES[ext] ?? (isBinary(body) ? "application/octet-stream" : "text/plain; charset=utf-8")
    send(response, 200, body, type, extraHeaders)
  }
  // A file from the allowed roots, streamed, with byte ranges so a video can seek.
  const sendRange = (request, response, { real, fd, size, bytes }, extraHeaders) => {
    let streaming = false
    try {
      const ext = extname(real).toLowerCase()
      let type = extraHeaders?.["Content-Type"] ?? TYPES[ext]
      if (!type) {
        const head = Buffer.alloc(Math.min(size, 8192))
        readSync(fd, head, 0, head.length, 0)
        type = isBinary(head) ? "application/octet-stream" : "text/plain; charset=utf-8"
      }
      const headers = { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes", ...extraHeaders }
      let start = 0
      let end = size - 1
      let status = 200
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range ?? "").trim())
      if (range && (range[1] !== "" || range[2] !== "")) {
        if (range[1] === "") {
          // A suffix: the last N bytes.
          start = Math.max(0, size - Number(range[2]))
        } else {
          start = Number(range[1])
          if (range[2] !== "") end = Math.min(end, Number(range[2]))
        }
        if (start >= size || start > end) {
          response.writeHead(416, { ...headers, "Content-Range": `bytes */${size}`, "Content-Length": 0 })
          return response.end()
        }
        status = 206
        headers["Content-Range"] = `bytes ${start}-${end}/${size}`
      }
      headers["Content-Length"] = size === 0 ? 0 : end - start + 1
      response.writeHead(status, headers)
      if (request.method === "HEAD" || size === 0) return response.end()
      if (bytes) return response.end(bytes.subarray(start, end + 1))
      const stream = createReadStream(null, { fd, start, end })
      streaming = true
      stream.on("error", () => response.destroy())
      response.on("close", () => stream.destroy())
      stream.pipe(response)
    } finally {
      // A stream owns and closes its descriptor. All responses without one close it here.
      if (!streaming && fd !== undefined) closeSync(fd)
    }
  }
  const staticUnder = (response, base, path) => {
    const target = resolve(base, `.${path}`)
    if (target !== base && !target.startsWith(base + sep)) return send(response, 403, { error: "refused" })
    let real
    try {
      real = realpathSync.native(target)
      if (statSync(real).isDirectory()) real = realpathSync.native(join(real, "index.html"))
    } catch {
      return send(response, 404, { error: "not found" })
    }
    const root = rootOf(base)
    const found = resolveFile(real, [root])
    if (found.error) return send(response, found.status, { error: found.error })
    try {
      const name = relative(root.real, found.real)
      const trusted = ["index.html", "assets/site.js", "assets/data.js", "assets/site.css"].includes(name)
        && relative(base, target) === name
      const body = readFileSync(found.fd)
      return trusted ? send(response, 200, body, TYPES[extname(name)], pagePolicy) : send(response, 200, body, assetType(name), assetPolicy)
    } finally { closeSync(found.fd) }
  }

  const sendMarkdown = (response, file, bytes) =>
    bytes.length > MAX_MARKDOWN ? send(response, 413, { error: "too large to render" }) : send(response, 200, renderDocument(file, roots[0].real, bytes))

  const readBody = (request) =>
    new Promise((resolveBody, reject) => {
      const chunks = []
      let size = 0
      // An oversized body is read to its end and dropped, so the client still gets its 413.
      request.on("data", (chunk) => {
        size += chunk.length
        if (size <= MAX_BODY) chunks.push(chunk)
      })
      request.on("end", () => (size > MAX_BODY ? reject(Object.assign(new Error("body too large"), { status: 413 })) : resolveBody(Buffer.concat(chunks).toString("utf8"))))
      request.on("error", reject)
    })

  const append = (record) => {
    const fd = openSync(answersFile, "a")
    try {
      // Start on a fresh line if the file ends in a torn write.
      let prefix = ""
      try {
        const size = statSync(answersFile).size
        if (size > 0) {
          const last = Buffer.alloc(1)
          const reader = openSync(answersFile, "r")
          try {
            if (readSync(reader, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a) prefix = "\n"
          } finally {
            closeSync(reader)
          }
        }
      } catch {}
      writeSync(fd, `${prefix}${JSON.stringify(record)}\n`)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }

  // An item as the page receives it: a verify item carries the standing answer it verifies.
  const withAnswer = (item, standing) => (item.kind === "verify" ? { ...item, verifies: verifies(item.answerRef, standing) } : item)

  const fingerprints = new Map()
  function reviewedItem(raw, slices) {
    const item = { ...raw }
    if (!item.commit && item.files?.length && slices?.[item.id]?.commit) item.commit = slices[item.id].commit
    const assets = Object.create(null)
    const capture = (path) => {
      if (typeof path !== "string" || Object.hasOwn(assets, path)) return
      const found = resolveFile(path, roots)
      if (found.error) { assets[path] = null; return }
      try {
        const { dev, ino, size, ctimeNs } = fstatSync(found.fd, { bigint: true })
        const key = [dev, ino, size, ctimeNs].join(":")
        let digest = fingerprints.get(key)
        if (!digest) {
          digest = hash(readFileSync(found.fd))
          if (fingerprints.size >= 2048) fingerprints.delete(fingerprints.keys().next().value)
          fingerprints.set(key, digest)
        }
        assets[path] = digest
      } finally { closeSync(found.fd) }
    }
    if (!item.commit) for (const file of item.files ?? []) capture(file.path)
    function captureMedia(value) {
      if (Array.isArray(value)) return value.forEach(captureMedia)
      if (!value || typeof value !== "object") return
      capture(value.path)
      capture(value.chapters)
      captureMedia(value.media)
    }
    for (const value of [item.media, item.before, item.after, item.links]) captureMedia(value)
    const reviewed = Object.fromEntries(Object.entries(item).filter(([field]) => !UNREVIEWED.has(field)))
    return { ...item, assets, digest: hash(JSON.stringify([reviewed, assets])) }
  }

  const answer = async (request, response) => {
    if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) return send(response, 415, { error: "send application/json" })
    let input
    try {
      input = JSON.parse(await readBody(request))
    } catch (error) {
      return send(response, error.status ?? 400, { error: error.status ? error.message : "invalid JSON" })
    }
    if (!input || typeof input !== "object") return send(response, 400, { error: "an Answer object is required" })
    const { itemId, action } = input
    if (typeof itemId !== "string" || itemId === "" || itemId.length > 512) return send(response, 400, { error: "itemId required" })
    if (!ACTIONS.includes(action)) return send(response, 400, { error: `action must be one of ${ACTIONS.join(", ")}` })
    const text = input.text ?? ""
    if (typeof text !== "string" || text.length > 50_000) return send(response, 400, { error: "text must be a string under 50,000 characters" })
    if (action === "option" && (typeof input.option !== "string" || !/^[1-9]$/.test(input.option))) return send(response, 400, { error: "option must be 1-9" })
    // "all": Will's note applies to every item of this kind (zoom, a missing timeline), not only this one.
    if (input.scope !== undefined && input.scope !== "all") return send(response, 400, { error: 'scope must be "all"' })
    const current = state()
    const item = current.queue.items.find((candidate) => candidate.id === itemId)
    if (action === "undo" && !current.stacks.get(itemId)?.length) return send(response, 409, { error: "nothing to undo" })
    const undone = action === "undo" ? current.stacks.get(itemId).at(-1) : null
    if (undone && input.answerId !== undone.answerId) return send(response, 409, { error: "answer changed since you selected it" })
    // The curator replaced the item after Will opened it: refuse, and send the version now queued.
    if (action !== "undo" && (!item || current.queue.error)) return send(response, 409, { error: "item unavailable" })
    // Without coverage.json, a slice that names no commit may be showing the wrong version of its code.
    if (action !== "undo" && current.coverageError && item.files?.length && !item.commit) return send(response, 409, { error: "coverage.json is unreadable" })
    // The check and fsynced append run without yielding: another tab or a retry cannot add a second answer.
    if (action !== "undo" && isHidden(item ?? { id: itemId }, current.stacks, current.at))
      return send(response, 409, { error: "already answered" })
    if (item && action !== "undo" && (input.digest !== item.digest || VERSION_FIELDS.some((field) => (input[field] ?? null) !== (item[field] ?? null))))
      return send(response, 409, { error: "changed since you opened it", item })
    if (action === "option" && !optionKeys(item).includes(input.option)) return send(response, 400, { error: "option not offered" })
    if (action === "approve" && ["decision", "question"].includes(item.kind)) return send(response, 400, { error: "approve not offered" })
    // An undo names the version it retracts, not the one queued now.
    const version = undone ?? item
    const record = {
      itemId,
      answerId: randomUUID(),
      ...(undone ? { undoes: undone.answerId } : {}),
      at: new Date(now()).toISOString(),
      action,
      ...(action === "option" ? { option: input.option } : {}),
      ...(input.scope === "all" && action !== "undo" ? { scope: "all", kind: item?.kind ?? (typeof input.kind === "string" ? input.kind.slice(0, 40) : null) } : {}),
      text,
      digest: version.digest,
      commit: version.commit ?? null,
      revision: version.revision ?? null,
      ...(version.addedAt ? { addedAt: version.addedAt } : {}),
      title: version.title ?? "",
    }
    append(record)
    log({ event: "answer", itemId, action, answerId: record.answerId })
    emit()
    return send(response, 200, { ok: true, answer: record })
  }

  const handle = async (request, response) => {
    if (!allowedHosts().has(String(request.headers.host ?? "").toLowerCase())) return send(response, 403, { error: "refused: host" })
    // `//other.example/…` is a path here: resolved as a reference, it would name another origin and pass the check below.
    if (!request.url.startsWith("/")) return send(response, 400, { error: "bad path" })
    const url = new URL(`http://${request.headers.host}${request.url}`)
    let path = url.pathname
    if (path.startsWith("/api/file/")) {
      try { url.searchParams.set("path", decodeURIComponent(path.slice("/api/file/".length))) }
      catch { return send(response, 400, { error: "bad path" }) }
      path = "/api/file"
    }
    if (request.method === "POST") {
      const origin = request.headers.origin
      if (origin !== undefined && origin !== url.origin) return send(response, 403, { error: "refused: origin" })
      if (path === "/api/answer") {
        if (request.headers["x-maintainer-write"] !== "1") return send(response, 403, { error: "maintainer credentials required" })
        if (!authorized(request)) {
          if (writeToken) return send(response, 401, { error: "maintainer credentials required" }, "application/json; charset=utf-8", { "WWW-Authenticate": 'Basic realm="Maintainer queue"' })
          return send(response, 403, { error: "maintainer credentials required" })
        }
        return answer(request, response)
      }
      return send(response, 404, { error: "not found" })
    }
    if (request.method !== "GET" && request.method !== "HEAD") return send(response, 405, { error: "method not allowed" })

    if (path === "/api/queue") {
      const { queue, visible, last, coverageError } = state()
      const items = visible
      return send(response, 200, { version: queue.version, generatedAt: queue.generatedAt, missing: Boolean(queue.missing), error: queue.error ?? coverageError, invalid: queue.invalid, items, last: last ? { itemId: last.itemId, answerId: last.answerId, title: last.title ?? "", action: last.action, at: last.at } : null })
    }
    if (path === "/api/stats") return send(response, 200, stats())
    if (path === "/api/events") {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" })
      response.write(`retry: 1000\n\nevent: client\ndata: ${JSON.stringify({ version: clientVersion() })}\n\n`)
      listeners.add(response)
      request.on("close", () => listeners.delete(response))
      return
    }
    if (url.searchParams.has("digest") && ["/api/file", "/api/outline", "/api/markdown"].includes(path)) {
      const id = url.searchParams.get("slice")
      const queue = readQueue()
      const raw = queue.items.find((entry) => entry.id === id)
      const item = raw && reviewedItem(raw, readCoverage().value?.slices)
      if (!item || queue.error || item.digest !== url.searchParams.get("digest")) return send(response, 409, { error: "review changed" })
      const requested = url.searchParams.get("path")
      const recordedCode = item.commit && item.files?.some((file) => file.path === requested)
      if (!recordedCode && Object.hasOwn(item.assets, requested)) {
        const found = resolveFile(requested, roots)
        if (found.error) return send(response, found.status, { error: found.error })
        let bytes
        try { bytes = readFileSync(found.fd) } finally { closeSync(found.fd) }
        if (hash(bytes) !== item.assets[requested]) return send(response, 409, { error: "asset changed" })
        if (path === "/api/outline") return send(response, 200, OUTLINE_EXT.has(extname(requested).toLowerCase())
          ? { supported: true, ...outlineOf(await loadTypeScript(), bytes.toString("utf8"), requested) } : { supported: false })
        if (path === "/api/markdown") return sendMarkdown(response, found.real, bytes)
        return sendRange(request, response, { real: found.real, bytes, size: bytes.length }, { ...assetPolicy, "Content-Type": assetType(found.real) })
      }
      if (!item.commit || (!recordedCode && path === "/api/markdown")) return send(response, 403, { error: "file outside review" })
      if (!/^[a-f0-9]{40,64}$/i.test(item.commit)) return send(response, 409, { error: "immutable commit required" })
      url.searchParams.set("expectedCommit", item.commit)
    }
    if (path === "/api/file") {
      const requested = url.searchParams.get("path")
      const recorded = recordedFile(url, requested)
      if (recorded?.error) return send(response, recorded.status, { error: recorded.error })
      if (recorded) {
        return send(response, 200, recorded.body, assetType(recorded.path), assetPolicy)
      }
      const found = resolveFile(requested, roots)
      if (found.error) return send(response, found.status, { error: found.error })
      // A design renders in a sandboxed frame; opened directly, the page is sandboxed too.
      return sendRange(request, response, found, { ...assetPolicy, "Content-Type": assetType(found.real) })
    }
    if (path === "/api/markdown") {
      const recorded = recordedFile(url)
      if (recorded?.error) return send(response, recorded.status, { error: recorded.error })
      if (recorded) return sendMarkdown(response, resolve(roots[0].real, recorded.path), recorded.body)
      const found = resolveFile(url.searchParams.get("path"), roots)
      if (found.error) return send(response, found.status, { error: found.error })
      try {
        return sendMarkdown(response, found.real, readFileSync(found.fd))
      } finally {
        closeSync(found.fd)
      }
    }
    if (path === "/api/outline") {
      const recorded = recordedFile(url)
      if (recorded?.error) return send(response, recorded.status, { error: recorded.error })
      if (recorded) return send(response, 200, OUTLINE_EXT.has(extname(recorded.path).toLowerCase())
        ? { supported: true, ...outlineOf(await loadTypeScript(), recorded.body.toString("utf8"), recorded.path) }
        : { supported: false })
      const found = resolveFile(url.searchParams.get("path"), roots)
      if (found.error) return send(response, found.status, { error: found.error })
      try {
        return send(response, 200, await outline(found))
      } finally {
        closeSync(found.fd)
      }
    }
    if (path === "/queue/") return send(response, 308, "", "text/plain", { Location: "/queue" + url.search })
    if (path === "/queue" && writeToken && !authorized(request)) return send(response, 401, "Sign in to review", "text/plain", { "WWW-Authenticate": 'Basic realm="Maintainer queue"' })
    if (path === "/queue") return sendFile(response, join(clientDir, "queue.html"), pagePolicy)
    if (path.startsWith("/queue/")) {
      const name = path.slice("/queue/".length)
      if (!/^queue[\w.-]*\.(js|css)$/.test(name)) return send(response, 404, { error: "not found" })
      return sendFile(response, join(clientDir, name))
    }
    if (!existsSync(join(site, "index.html"))) return send(response, 404, "Build the site first: node apps/maintainer-site/build.mjs\n", "text/plain; charset=utf-8")
    let decoded
    try {
      decoded = decodeURIComponent(path)
    } catch {
      return send(response, 400, { error: "bad path" })
    }
    return staticUnder(response, site, decoded === "/" ? "/index.html" : decoded)
  }

  const server = createServer((request, response) => {
    response.on("finish", () => {
      if (response.statusCode >= 400) log({ event: "request", method: request.method, path: request.url.split("?")[0], status: response.statusCode })
    })
    handle(request, response).catch((error) => {
      log({ event: "error", error: reason(error), at: String(error?.stack ?? "").split("\n").find((line) => /^\s+at /.test(line))?.trim() ?? null })
      if (!response.headersSent) send(response, 500, { error: String(error.message ?? error) })
      else response.end()
    })
  })
  const ready = new Promise((resolveReady, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => resolveReady(`http://localhost:${server.address().port}`))
  })
  const close = () =>
    new Promise((resolveClose) => {
      clearInterval(ticker)
      clearInterval(keepAlive)
      clearTimeout(pending)
      clearTimeout(clientTimer)
      watcher.close()
      clientWatcher.close()
      for (const response of listeners) response.end()
      listeners.clear()
      server.closeAllConnections?.()
      server.close(() => resolveClose())
    })
  return { server, ready, close, queueFile, answersFile, emit, state }
}

// A Markdown file as a page, the way a README renders: links and images resolve beside the file and go through
// /api/file, so its refusals hold; raw HTML is sanitized by markdown.mjs.
export function renderDocument(file, repoReal, source = file) {
  const dir = dirname(file)
  const external = (href) => /^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)
  const target = (href) => {
    const hash = href.indexOf("#")
    let path = hash < 0 ? href : href.slice(0, hash)
    try {
      path = decodeURIComponent(path)
    } catch {}
    const absolute = resolve(dir, path)
    const inRepo = relative(repoReal, absolute)
    return { path: inRepo && !inRepo.startsWith("..") && !isAbsolute(inRepo) ? inRepo.split(sep).join("/") : absolute, anchor: hash < 0 ? "" : href.slice(hash) }
  }
  const { html, title } = renderMarkdown(Buffer.isBuffer(source) ? source.toString("utf8") : readFileSync(source, "utf8"), {
    link(href) {
      if (href.startsWith("#")) return { href }
      if (external(href)) {
        const safe = safeUrl(href)
        return safe ? { href: safe, cls: "ext", title: null } : { href: null, cls: "broken", title: "Unsafe link" }
      }
      const { path, anchor } = target(href)
      return { href: `/api/file?path=${encodeURIComponent(path)}${anchor}`, cls: "file", title: path }
    },
    image(src) {
      if (external(src)) return { href: safeUrl(src) }
      return { href: `/api/file?path=${encodeURIComponent(target(src).path)}` }
    },
  })
  return { html, title }
}

// The item's context as HTML. Repository paths open inline in the queue, never as a new page.
function renderContext(context) {
  if (typeof context !== "string" || context === "") return ""
  return renderMarkdown(context, {
    link(href) {
      // `#<item id>` opens that item.
      if (href.startsWith("#")) return { href }
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)) {
        const safe = safeUrl(href)
        return safe ? { href: safe, cls: "ext", title: null } : { href: null, cls: "broken", title: "Unsafe link" }
      }
      const path = href.replace(/^\//, "").replace(/#.*$/, "")
      return { href: `/api/file?path=${encodeURIComponent(path)}`, cls: "file", title: path }
    },
    image(src) {
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(src)) return { href: safeUrl(src) }
      return { href: `/api/file?path=${encodeURIComponent(src)}` }
    },
  }).html
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ready } = startServer({ log: (entry) => console.error(JSON.stringify({ at: new Date().toISOString(), ...entry })) })
  ready.then(
    (url) => console.log(`${url}/queue`),
    (error) => {
      console.error(error.message)
      process.exit(1)
    },
  )
}
