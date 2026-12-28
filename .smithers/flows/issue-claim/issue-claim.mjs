#!/usr/bin/env node

// Shared issue-claim convention for every agent, session, machine and Cloud worker:
//   pnpm issue-claim check   <repo>#<n> [--by NAME]
//   pnpm issue-claim claim   <repo>#<n> [--by NAME] [--note TEXT]
//   pnpm issue-claim release <repo>#<n> [--by NAME] [--note TEXT] [--force]
//   pnpm issue-claim comment <repo>#<n> (--body TEXT | --body-file PATH) [--close] [--pr]
//                                        [--landed SHA] [--release [--by NAME] [--note TEXT] [--force]]
// Non-completion: --close --reason not-planned|duplicate|superseded --note <link>.
// Spike: --close --reason spike-verdict --landed SHA --receipt verdict.json --note <approval URL>.
// Every non-completion reason needs a note; duplicate/superseded identify the replacement.
// <repo> is `name` (org smithersai) or `owner/name`. NAME defaults to ISSUE_CLAIM_BY,
// then CLAUDE_SESSION_NAME, then `<user>-<parent pid>`; the host is os.hostname().
//
// A claim is the `in-progress` label plus the comment
//   Claimed by <NAME> on <host> at <UTC>; expires <UTC+6h>
// Claiming again as the same NAME and host refreshes it once the claim is an hour old;
// sooner it is a no-op, so a retried claim never posts a second comment. A claim ends at
// a later comment with a `Released by ...` line, or at its expiry; a stale claim may be
// taken over. Only a comment by an owner, member or collaborator of the repository, or by
// the GitHub App this machine writes as, claims or releases: anyone can comment on a public
// issue, and a stranger's `Claimed by` or `Released by` line is not read. Release removes the label and, when it ends a live claim, comments
// `Released by <NAME> on <host> at <UTC>: <note>`. `comment --release` appends that line
// to a new receipt, or posts a separate release when that receipt already exists; `--close` then closes
// the issue (`--pr`: the pull request). A body already on the issue is never posted again.
//
// Every GitHub call goes through the machine's GitHub proxy (.smithers/flows/issue-claim/github-proxy.mjs, started
// on first use; SMITHERS_GITHUB_PROXY, default http://127.0.0.1:47821) as `gh api` with an
// absolute proxy URL. The proxy holds the credential (the configured GitHub App's
// installation on the issue's owner, else the operator's token; see github-app-auth.mjs) and
// the one rate limiter of that principal on the machine: writes start at least 1 s apart, at
// most 80 a minute and 500 an hour, and a GitHub rate-limit response pauses every caller.
// Before writing, a command asks the proxy whether all its writes can start within the
// proxy's one-minute wait, so it makes all of them or none.
// Prints one JSON line naming the principal (`identity`). Exit 0: done, or free for you;
// 2: held by someone else; 75: rate limited, retry after `retry_at` (not a failed attempt,
// nothing to undo); 1: error. ISSUE_CLAIM_GH replaces the `gh` binary (tests).

import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { homedir, hostname, userInfo } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"

import { spikeGate } from "../evidence/check-evidence.mjs"

import { proxyUrl } from "./github-proxy.mjs"

export const LABEL = "in-progress"
export const COLOR = "fbca04"
export const HOURS = 6
export const REFRESH_AFTER = 3600_000
export const TRANSIENT = 75
const CLAIM = /^Claimed by (.+) on (\S+) at (\S+); expires (\S+?)\.?(?:\s|$)/
const RELEASE = /^Released by /m
const RELEASE_SUFFIX = /^\n\nReleased by .+ on \S+ at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z):(?: [\s\S]*)?$/
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"])
const LIMITED = /secondary rate limit|rate limit exceeded|abuse detection|HTTP 429/i

export const parseRef = (ref) => {
  const match = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)$/.exec(ref ?? "")
  if (!match) throw new Error(`expected <repo>#<n> or <owner>/<repo>#<n>, got ${JSON.stringify(ref)}`)
  return { repo: `${match[1] ?? "smithersai"}/${match[2]}`, number: Number(match[3]) }
}

/**
 * Whether a comment may claim or release: its author is an owner, member or collaborator
 * of the repository (the associations `issue-sweep/github.ts` trusts), or is the GitHub
 * App the proxy writes as. GitHub reports an App's own comments as `NONE`, so a machine
 * that claims as `app:<slug>@<owner>` reads the comments of `<slug>[bot]`, a login no
 * person can register.
 */
export const trustedComment = (comment, principal) => {
  if (TRUSTED.has(comment.author_association)) return true
  const app = /^app:([^@]+)@/.exec(principal ?? "")
  return app !== null && comment.user?.login === `${app[1]}[bot]`
}

/**
 * The current holder of an issue, or null when it is free. `comments` are in
 * creation order with `body`, `created_at`, `author_association` and `user`; a comment
 * `trustedComment` refuses for `principal` is not read. `labeledAt` is the latest time the
 * label was added, used as the claim time when no claim comment explains the label.
 * A claim by another agent while an earlier one is live does not displace it, so
 * two agents racing to claim agree on the first.
 */
export const holder = ({ labeled, comments, labeledAt, principal }, now = Date.now()) => {
  let current = null
  for (const comment of comments) {
    if (!trustedComment(comment, principal)) continue
    const body = comment.body ?? ""
    const at = Date.parse(comment.created_at ?? "")
    if (RELEASE.test(body)) current = null
    const match = CLAIM.exec(body)
    if (!match) continue
    const claim = { by: match[1], host: match[2], at: match[3], expires: match[4], line: body.split("\n")[0] }
    const live = current && !(Date.parse(current.expires) <= at)
    if (!live || (current.by === claim.by && current.host === claim.host)) current = claim
  }
  if (!current && labeled) {
    const at = Date.parse(labeledAt ?? "")
    // An unknown label time never goes stale: take it over only by hand, with --force on release.
    current = { by: "unknown", host: "unknown", at: labeledAt, line: `${LABEL} label without a claim comment`,
      expires: Number.isFinite(at) ? new Date(at + HOURS * 3600_000).toISOString() : null }
  }
  if (!current) return null
  const expires = Date.parse(current.expires)
  return { ...current, stale: Number.isFinite(expires) && expires <= now }
}

export const claimBody = ({ by, host, now, takeover, note }) => [
  `Claimed by ${by} on ${host} at ${now.toISOString()}; expires ${new Date(now.getTime() + HOURS * 3600_000).toISOString()}`,
  ...(takeover ? [`Took over a stale claim: ${takeover}`] : []),
  ...(note ? [note] : [])
].join("\n")

export const releaseBody = ({ by, host, now, note }) => `Released by ${by} on ${host} at ${now.toISOString()}: ${note || "done"}`

/** A call GitHub or the proxy refused for rate limiting, or one the proxy cannot start soon: retry at `retryAt`. */
export class Transient extends Error {
  constructor(message, retryAt) {
    super(message)
    this.retryAt = retryAt
  }
}

/** Splits `gh api -i` output into lower-cased headers and the body; output without a status line is all body. */
export const splitResponse = (text = "") => {
  const match = /^HTTP\/[\d.]+ \d{3}[^\n]*\n([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(text)
  if (!match) return { headers: {}, body: text }
  const headers = Object.fromEntries(match[1].split(/\r?\n/).filter((line) => line.includes(":"))
    .map((line) => [line.slice(0, line.indexOf(":")).trim().toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]))
  return { headers, body: match[2] }
}

const limited = (text, headers) => LIMITED.test(text) ||
  (/HTTP 403/.test(text) && (headers["retry-after"] !== undefined || headers["x-ratelimit-remaining"] === "0"))

const errorText = (error) => `${error.stderr ?? ""}\n${error.message ?? ""}\n${error.stdout ?? ""}`

const firstLine = (error) => String(error.stderr || error.message).trim().split("\n")[0]

const defaultGh = (args) => {
  const binary = process.env.ISSUE_CLAIM_GH || "gh"
  return execFileSync(binary, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 })
}

/** Starts the machine's GitHub proxy unless it answers. */
const defaultEnsure = (env) => {
  execFileSync(process.execPath, [new URL("./github-proxy.mjs", import.meta.url).pathname, "--ensure"],
    { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 })
}

/**
 * GitHub through the proxy at `base`: `gh api` with absolute proxy URLs, so `gh` sends no
 * token and every call spends the machine's one budget. A rate-limited call throws Transient.
 */
export const proxied = ({ gh, base, now = () => new Date() }) => {
  const at = (args) => args.map((arg) => /^repos\//.test(arg) ? `${base}/${arg}` : arg)
  const deferred = (retryAt, why) => new Transient(`${why}; retry after ${new Date(retryAt).toISOString()}`, retryAt)
  const read = (args) => {
    try { return gh(at(args)) } catch (error) {
      if (LIMITED.test(errorText(error))) throw deferred(now().getTime() + 60_000, `GitHub rate limit on read: ${firstLine(error)}`)
      throw error
    }
  }
  return {
    /** The principal the proxy runs `repo` as; throws Transient unless `writes` writes can start soon. */
    admit(repo, writes) {
      const answer = JSON.parse(read(["api", `${base}/_smithers/admission?repo=${encodeURIComponent(repo)}&writes=${writes}`]))
      if (answer.deferred) throw deferred(Date.parse(answer.startsAt), "the GitHub write budget is booked")
      return answer.principal
    },
    read,
    write(args) {
      let out
      try { out = gh(at(["api", "-i", ...args.slice(1)])) } catch (error) {
        const { headers } = splitResponse(String(error.stdout ?? ""))
        if (!limited(errorText(error), headers)) throw error
        const retryAt = Date.parse(headers["x-smithers-retry-at"] ?? "") ||
          now().getTime() + Math.max(Number(headers["retry-after"]) * 1000 || 0, 60_000)
        throw deferred(retryAt, `GitHub rate limit: ${firstLine(error)}`)
      }
      return splitResponse(out).body
    }
  }
}

const pages = (text) => JSON.parse(text || "[]").flat()

/**
 * Reads the issue's label, comments and, only when needed, its latest `in-progress` label
 * event. `principal` is who the proxy writes as; it rides along for `holder`.
 */
export const read = ({ repo, number }, gh = defaultGh, principal) => {
  const base = `repos/${repo}/issues/${number}`
  const issue = JSON.parse(gh(["api", base]))
  const labeled = (issue.labels ?? []).some((label) => (label.name ?? label) === LABEL)
  const comments = pages(gh(["api", "--paginate", "--slurp", `${base}/comments?per_page=100`]))
  let labeledAt = null
  if (labeled && !holder({ labeled: false, comments, principal })) {
    const events = pages(gh(["api", "--paginate", "--slurp", `${base}/events?per_page=100`]))
    labeledAt = events.filter((event) => event.event === "labeled" && event.label?.name === LABEL).at(-1)?.created_at ?? null
  }
  return { state: issue.state, labeled, comments, labeledAt, principal }
}

const mine = (claim, me) => claim && claim.by === me.by && claim.host === me.host

const text = { type: "string" }, flag = { type: "boolean", default: false }
const OPTIONS = { by: text, note: text, body: text, "body-file": text, reason: text, landed: text, receipt: { type: "string", multiple: true, default: [] }, force: flag, close: flag, pr: flag, release: flag }

/**
 * The options after the issue reference. An unknown, misspelled or valueless option is an error, and a value is never
 * read as a flag. A value may start with a dash, as a Markdown list does; one that names an option needs `--note=--force`.
 */
const parseOptions = (args) => {
  const joined = []
  const named = (arg) => arg?.startsWith("--") && Object.hasOwn(OPTIONS, arg.slice(2))
  for (let at = 0; at < args.length; at++) {
    const value = args[at + 1]
    if (named(args[at]) && OPTIONS[args[at].slice(2)].type === "string" && value?.startsWith("-") && !named(value)) {
      joined.push(`${args[at]}=${value}`)
      at++
    } else joined.push(args[at])
  }
  return parseArgs({ args: joined, options: OPTIONS, strict: true, allowPositionals: false }).values
}

/** Runs a command through the machine's GitHub proxy, starting it first when it is not running. */
export const run = (argv, { gh = defaultGh, now = () => new Date(), env = process.env, ensure = defaultEnsure, cwd = process.cwd(), jj = args => execFileSync("jj", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() } = {}) => {
  const [command, ref, ...rest] = argv
  if (!["check", "claim", "release", "comment"].includes(command)) {
    throw new Error("usage: issue-claim.mjs check|claim|release|comment <repo>#<n> [--by NAME] [--note TEXT] [--force] [--body TEXT | --body-file PATH] [--close --landed SHA | --close --reason not-planned|duplicate|superseded|spike-verdict --note LINK] [--pr] [--release]")
  }
  const issue = parseRef(ref)
  const { by, note, body: bodyText, "body-file": bodyFile, reason: closeReason, landed, receipt: receipts, force, close: closing, pr, release: releasing } = parseOptions(rest)
  const me = { by: by || env.ISSUE_CLAIM_BY || env.CLAUDE_SESSION_NAME || `${userInfo().username}-${process.ppid}`, host: hostname() }
  const id = `${issue.repo}#${issue.number}`
  if (command === "comment" && closing) {
    if (closeReason !== undefined && (!["completed", "not-planned", "duplicate", "superseded", "spike-verdict"].includes(closeReason) || (closeReason !== "completed" && !note?.trim()) || (["duplicate", "superseded"].includes(closeReason) && !/(?:[\w.-]+\/[\w.-]+#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+|\b[a-f0-9]{40}\b)/.test(note)))) return { code: 2, out: { issue: id, action: "evidence-refused", checks: [{ check: "reason", reason: "coverage" }] } }
    if (closeReason === "spike-verdict") {
      const checks = spikeGate({root:cwd, issue, landed, note, receipts})
      if (checks.length) return {code:2,out:{issue:id,action:"evidence-refused",checks}}
    }
    if (!closeReason || closeReason === "completed") {
      try {
        if (!/^[a-f0-9]{40}$/.test(landed ?? "")) throw new Error("full SHA required")
        jj(["git", "fetch", "--remote", "origin"])
        if (jj(["log", "--no-graph", "-r", `${landed} & ::main@origin`, "-T", "commit_id"]) !== landed) throw new Error("not on main")
      } catch {
        return { code: 2, out: { issue: id, action: "evidence-refused", checks: [{ check: "landed", reason: "landed" }] } }
      }
    }
  }
  ensure(env)
  const github = proxied({ gh, base: proxyUrl(env), now })
  const write = (args) => github.write(args)
  let identity
  const readIssue = () => read(issue, github.read, identity)
  const base = `repos/${issue.repo}/issues/${issue.number}`
  const unlabel = ["api", "--method", "DELETE", `${base}/labels/${LABEL}`]
  const admit = (writes) => { identity = github.admit(issue.repo, writes) }
  const result = (code, out) => ({ code, out: { ...out, identity } })
  try {
    if (command === "comment" && closing && closeReason === "spike-verdict") {
      const checks = spikeGate({root:cwd, issue, landed, note, receipts, github:{json:path => JSON.parse(github.read(["api",path]))}})
      if (checks.length) return {code:2,out:{issue:id,action:"evidence-refused",checks}}
    }
    admit(0)
    const initial = readIssue()
    const before = holder(initial, now().getTime())
    const blocked = before && !before.stale && !mine(before, me)
    // A live claim a release must end with a comment; a bare label only needs removing.
    const live = before && !before.stale && before.by !== "unknown"
    if (command === "check") return result(blocked ? 2 : 0, { issue: id, free: !before || before.stale, mine: Boolean(mine(before, me)), holder: before })
    if (command === "comment") {
      const body = (bodyText ?? (bodyFile ? readFileSync(bodyFile, "utf8") : "")).trim()
      if (!body) throw new Error("comment needs --body TEXT or --body-file PATH")
      const release = releasing && (!blocked || force)
      const posted = initial.comments.some((comment) => {
        const existing = (comment.body ?? "").trim()
        if (existing === body) return true
        if (!existing.startsWith(body)) return false
        const suffix = RELEASE_SUFFIX.exec(existing.slice(body.length))
        return suffix !== null && Number.isFinite(Date.parse(suffix[1])) && new Date(suffix[1]).toISOString() === suffix[1]
      })
      const close = closing && initial.state !== "closed"
      const unlabeling = release && initial.labeled
      const line = release && live ? releaseBody({ ...me, now: now(), note }) : ""
      const comment = posted ? line : body + (line ? `\n\n${line}` : "")
      admit(Number(unlabeling) + Number(Boolean(comment)) + Number(close))
      if (unlabeling) write(unlabel)
      if (comment) write(["api", `${base}/comments`, "-f", `body=${comment}`])
      if (close) {
        write(pr
          ? ["api", "--method", "PATCH", `repos/${issue.repo}/pulls/${issue.number}`, "-f", "state=closed"]
          : ["api", "--method", "PATCH", base, "-f", "state=closed", "-f", `state_reason=${closeReason === "duplicate" ? "duplicate" : closeReason && !["completed", "spike-verdict"].includes(closeReason) ? "not_planned" : "completed"}`])
      }
      return result(0, { issue: id, action: posted ? "already-commented" : "commented", closed: closing, ...(closeReason ? { reason: closeReason } : {}),
        released: release && Boolean(live || initial.labeled), ...(releasing && !release ? { holder: before } : {}) })
    }
    if (command === "release") {
      if (blocked && !force) return result(2, { issue: id, action: "refused", holder: before })
      admit(Number(initial.labeled) + Number(Boolean(live)))
      if (initial.labeled) write(unlabel)
      if (live) write(["api", `${base}/comments`, "-f", `body=${releaseBody({ ...me, now: now(), note })}`])
      return result(0, { issue: id, action: live || initial.labeled ? "released" : "already-released", by: me.by, host: me.host })
    }
    if (blocked) return result(2, { issue: id, action: "refused", holder: before })
    if (mine(before, me) && !before.stale && initial.labeled && now().getTime() - Date.parse(before.at) < REFRESH_AFTER) {
      return result(0, { issue: id, action: "held", holder: before })
    }
    ensureLabel(issue.repo, { read: github.read, write: (args) => { admit(1); write(args) }, dir: env.ISSUE_CLAIM_CACHE || join(homedir(), ".cache", "issue-claim") })
    admit(initial.labeled ? 1 : 2)
    if (!initial.labeled) write(["api", `${base}/labels`, "-f", `labels[]=${LABEL}`])
    const takeover = before && before.stale && !mine(before, me) ? before.line : undefined
    try {
      write(["api", `${base}/comments`, "-f", `body=${claimBody({ ...me, now: now(), takeover, note })}`])
    } catch (error) {
      if (!initial.labeled) {
        try {
          const after = holder(readIssue(), now().getTime())
          if (!after || after.by === "unknown") write(unlabel)
        } catch { /* keep the label when ownership cannot be checked */ }
      }
      throw error
    }
    const after = holder(readIssue(), now().getTime())
    if (!mine(after, me)) return result(2, { issue: id, action: "lost-race", holder: after })
    return result(0, { issue: id, action: takeover ? "took-over" : mine(before, me) ? "refreshed" : "claimed", holder: after })
  } catch (error) {
    if (!(error instanceof Transient)) throw error
    return result(TRANSIENT, { issue: id, action: "deferred", retry_at: new Date(error.retryAt).toISOString(), error: error.message })
  }
}

/** Creates the repository's `in-progress` label once; a marker file skips the lookup afterwards. */
const ensureLabel = (repo, { read, write, dir }) => {
  const marker = join(dir, `label-${repo.replace("/", "-")}`)
  try { statSync(marker); return } catch { /* not checked yet */ }
  try {
    read(["api", `repos/${repo}/labels/${LABEL}`])
  } catch (error) {
    if (!/HTTP 404|Not Found/i.test(errorText(error))) throw error
    write(["api", `repos/${repo}/labels`, "-f", `name=${LABEL}`, "-f", `color=${COLOR}`, "-f", "description=An agent is working this; see its Claimed by comment"])
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(marker, "")
}

const isMain = () => {
  try { return realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url).pathname) } catch { return false }
}

if (isMain()) {
  try {
    const { code, out } = run(process.argv.slice(2))
    console.log(JSON.stringify(out))
    process.exitCode = code
  } catch (error) {
    console.error(JSON.stringify({ error: String(error.stderr || error.message).trim().slice(0, 500) }))
    process.exitCode = 1
  }
}
