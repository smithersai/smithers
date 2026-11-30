/** Public immutable GitHub reads. Catalog: @smthrs/integrations GitHubClient;
 * existing citc/GitFormat verifies Git object IDs. No mirror's flattened file list can
 * attest modes or complete tree identity, so direct Git trees are verified. */
import { GitHub } from "@smthrs/integrations"
import { gitObjectHash } from "./citc/GitFormat.ts"
import { Clock, Data, Effect, Schema, Stream } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientResponse from "effect/http/HttpClientResponse"

export class PublicSourceError extends Data.TaggedError("PublicSourceError")<{
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly retryAtMs?: number
}> {}
export interface SourcePin {
  readonly owner: string
  readonly repo: string
  readonly defaultBranch: string
  readonly commitSha: string
  readonly treeSha: string
}
export interface SourceEntry {
  readonly path: string
  readonly sha: string
  readonly mode: "100644" | "100755" | "120000"
  readonly size: number
}
export interface PublicSourcePolicy {
  readonly maxFiles: number
  readonly maxTrees: number
  readonly maxBlobBytes: number
  readonly maxTotalBytes: number
  readonly maxDepth: number
  readonly maxPathBytes: number
  readonly maxDescriptorBytes: number
}
/** Verified workerd + SQLite + R2 envelope: 100 files, 32 directories,
 * 4 MiB total and 1 MiB per file. Larger imports need separate scale evidence. */
export const defaultPolicy: PublicSourcePolicy = {
  maxFiles: 100,
  maxTrees: 33,
  maxBlobBytes: 1024 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxDepth: 16,
  maxPathBytes: 1024,
  maxDescriptorBytes: 64 * 1024,
}
export interface PublicSource {
  readonly resolve: (owner: string, repo: string) => Effect.Effect<SourcePin, PublicSourceError>
  readonly enumerate: (pin: SourcePin) => Effect.Effect<readonly SourceEntry[], PublicSourceError>
  readonly readBlob: (pin: SourcePin, entry: SourceEntry) => Effect.Effect<Uint8Array, PublicSourceError>
}
const messages: Readonly<Record<string, string>> = {
  source_budget: "Source exceeds the initial import file, directory or byte limit. Use a smaller repository.",
  blob_budget: "A source file exceeds the initial import byte budget. Use a smaller repository.",
  descriptor_budget:
    "Source metadata exceeds the initial import budget. Use shorter paths or a smaller repository.",
  path_budget: "A source path exceeds the supported length or depth. Shorten the path.",
  unsupported_mode:
    "Gitlinks and special Git file modes cannot be imported. Remove them before adding this repository.",
  unsupported_empty_directory:
    "Explicit empty Git directories cannot be imported. Add a file to each empty directory.",
  response_budget: "GitHub's response exceeds the initial import budget. Use a smaller repository.",
  incomplete_tree: "GitHub returned an incomplete source tree. Use a smaller repository and retry.",
}
// GitHubClient preserves the provider's uncapped waits. A primary reset header
// accompanies even healthy responses and is meaningful only with a spent budget.
const quotaError = (details: Readonly<Record<string, unknown>> | undefined, now: number) => {
  const delay = details?.retryAfterUncappedMillis
  const reset = details?.ratelimitRemaining === "0" ? details.rateLimitResetAt : undefined
  const deadlines = [typeof delay === "number" ? now + delay : undefined, reset]
    .filter((value): value is number => typeof value === "number" && Number.isSafeInteger(value) &&
      value >= now && value <= 8_640_000_000_000_000)
  const retryAtMs = Math.ceil((deadlines.length ? Math.max(...deadlines) : now + 60_000) / 1000) * 1000
  return new PublicSourceError({
    code: "upstream_rate_limited", retryable: true, retryAtMs,
    message: `GitHub rate limit reached. Retry at ${new Date(retryAtMs).toUTCString()}.`,
  })
}
const refuse = (code: string) =>
  new PublicSourceError({
    code,
    message: messages[code] ?? "Public repository source unavailable.",
    retryable: false,
  })
const oid = (s: string) => /^[a-f0-9]{40}$/.test(s)
const segment = (s: string) =>
  s.length > 0 &&
  !/[\u0000/]/.test(s) &&
  s !== "." &&
  s !== ".." &&
  new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(s)) === s
const validPin = (p: SourcePin) =>
  /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(p.owner) &&
  /^[a-zA-Z0-9_.-]{1,100}$/.test(p.repo) &&
  p.repo !== "." &&
  p.repo !== ".." &&
  oid(p.commitSha) &&
  oid(p.treeSha)
const concat = (parts: readonly Uint8Array[]) => {
  const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    result.set(p, at)
    at += p.length
  }
  return result
}
const text = (s: string) => new TextEncoder().encode(s)
export const objectId = (kind: "blob" | "tree", bytes: Uint8Array) =>
  Effect.try({
    try: () => gitObjectHash(kind, bytes),
    catch: () => refuse("digest_failed"),
  })
const Entry = Schema.Struct({
  path: Schema.String,
  mode: Schema.String,
  type: Schema.String,
  sha: Schema.String,
  size: Schema.optionalKey(Schema.Number),
})
const Tree = Schema.Struct({ sha: Schema.String, truncated: Schema.Boolean, tree: Schema.Array(Entry) })
type TreeEntry = typeof Entry.Type
/** Git sorts directories as names ending in slash, using unsigned UTF-8 bytes. */
export const treeBytes = (entries: readonly TreeEntry[]) =>
  concat(
    [...entries]
      .sort((a, b) => {
        const aa = text(a.path + (a.type === "tree" ? "/" : ""))
        const bb = text(b.path + (b.type === "tree" ? "/" : ""))
        for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
          const d = aa[i]! - bb[i]!
          if (d) return d
        }
        return aa.length - bb.length
      })
      .flatMap((e) => [
        text(`${e.mode === "040000" ? "40000" : e.mode} ${e.path}\0`),
        Uint8Array.from(e.sha.match(/../g)!, (h) => parseInt(h, 16)),
      ]),
  )

/** All calls are anonymous and origin pinned. The caller provides its public-only
 * HttpClient; each operation belongs in its durable flow step. */
export const make = (policy: PublicSourcePolicy = defaultPolicy) =>
  Effect.gen(function* () {
    if (Object.values(policy).some((n) => !Number.isSafeInteger(n) || n <= 0))
      return yield* Effect.fail(refuse("invalid_policy"))
    // Effect's FetchHttpClient ignores HttpIncomingMessage.MaxBodySize in this
    // installed version. Bound the actual byte stream before the SDK reads text
    // or parses JSON; Content-Length is only an early refusal, never the proof.
    const http = yield* HttpClient.HttpClient
    const boundedHttp = HttpClient.transformResponse(
      http,
      Effect.flatMap((response) =>
        Effect.gen(function* () {
          const maxBytes = response.request.url.includes("/git/blobs/")
            ? Math.ceil(policy.maxBlobBytes * 1.4) + 32 * 1024
            : 128 * 1024
          const exceeded = () =>
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.DecodeError({
                request: response.request,
                response,
                cause: new Error("source_response_budget"),
              }),
            })
          if (Number(response.headers["content-length"]) > maxBytes) return yield* Effect.fail(exceeded())
          const chunks: Uint8Array[] = []
          let bytes = 0
          yield* Stream.runForEach(response.stream, (chunk) =>
            Effect.gen(function* () {
              bytes += chunk.length
              if (bytes > maxBytes) return yield* Effect.fail(exceeded())
              chunks.push(chunk)
            }),
          )
          return HttpClientResponse.fromWeb(
            response.request,
            new Response([204, 205, 304].includes(response.status) ? null : concat(chunks), {
              status: response.status,
              headers: response.headers,
            }),
          )
        }),
      ),
    )
    const client = yield* GitHub.GitHubClient.make({ apiBaseUrl: "https://api.github.com" }, {}).pipe(
      Effect.provideService(HttpClient.HttpClient, boundedHttp),
      Effect.mapError(() => refuse("configuration")),
    )
    const verify = (kind: "blob" | "tree", bytes: Uint8Array, sha: string) =>
      objectId(kind, bytes).pipe(
        Effect.mapError(() => refuse("digest_failed")),
        Effect.flatMap((actual) => (actual === sha ? Effect.void : Effect.fail(refuse("identity_mismatch")))),
      )
    const get = <A>(path: string, schema: Schema.Schema<A>) =>
      client.request("GET", path, undefined, { schema }).pipe(
        Effect.catch((error) => {
          if (error.message.includes("source_response_budget")) return Effect.fail(refuse("response_budget"))
          const delay = error.details?.retryAfterUncappedMillis
          const deferredForbidden = error.details?.status === 403 && typeof delay === "number" &&
            Number.isSafeInteger(delay) && delay >= 0
          if (error.details?.rateLimited === true || error.details?.status === 429 || deferredForbidden) {
            return Clock.currentTimeMillis.pipe(Effect.flatMap(now => Effect.fail(quotaError(error.details, now))))
          }
          if (error.details?.status === 403) {
            return Effect.fail(new PublicSourceError({
              code: "upstream_forbidden",
              message: "GitHub refused anonymous access. Check that the repository is public, then retry.",
              retryable: false,
            }))
          }
          return Effect.fail(new PublicSourceError({
            code: "upstream_unavailable",
            message: "GitHub could not return public source. Retry later.",
            retryable: error.details?.retryable === true,
          }))
        }),
      )
    const base = (p: { owner: string; repo: string }) =>
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}`
    return {
      resolve: (owner, repo) =>
        Effect.gen(function* () {
          if (
            !validPin({ owner, repo, defaultBranch: "", commitSha: "0".repeat(40), treeSha: "0".repeat(40) })
          )
            return yield* Effect.fail(refuse("invalid_repository"))
          const metadata = yield* get(
            base({ owner, repo }),
            Schema.Struct({
              private: Schema.Boolean,
              full_name: Schema.String,
              default_branch: Schema.String,
            }),
          )
          if (
            metadata.private ||
            metadata.full_name.toLowerCase() !== `${owner}/${repo}`.toLowerCase() ||
            !metadata.default_branch
          )
            return yield* Effect.fail(refuse("not_public"))
          const branch = yield* get(
            `${base({ owner, repo })}/branches/${encodeURIComponent(metadata.default_branch)}`,
            Schema.Struct({
              name: Schema.String,
              commit: Schema.Struct({
                sha: Schema.String,
                commit: Schema.Struct({ tree: Schema.Struct({ sha: Schema.String }) }),
              }),
            }),
          )
          if (
            branch.name !== metadata.default_branch ||
            !oid(branch.commit.sha) ||
            !oid(branch.commit.commit.tree.sha)
          )
            return yield* Effect.fail(refuse("invalid_identity"))
          return {
            owner,
            repo,
            defaultBranch: metadata.default_branch,
            commitSha: branch.commit.sha,
            treeSha: branch.commit.commit.tree.sha,
          }
        }),
      enumerate: (pin) =>
        Effect.gen(function* () {
          if (!validPin(pin)) return yield* Effect.fail(refuse("invalid_identity"))
          // One primary Git API request, never an unverified flattened listing.
          // Every directory is reconstructed and checked against its own declared
          // object ID, including empty directories and the pinned root.
          const response = yield* get(`${base(pin)}/git/trees/${pin.treeSha}?recursive=1`, Tree)
          if (response.truncated || response.sha !== pin.treeSha)
            return yield* Effect.fail(refuse("incomplete_tree"))
          if (response.tree.length > policy.maxFiles + policy.maxTrees - 1)
            return yield* Effect.fail(refuse("source_budget"))
          const groups = new Map<string, TreeEntry[]>([["", []]])
          const treeIds = new Map<string, string>([["", pin.treeSha]])
          const names = new Set<string>()
          const files: SourceEntry[] = []
          let total = 0
          // Bound the fully escaped JSON answer, not only its unescaped paths:
          // the durable action persists JSON containing this descriptor JSON.
          let descriptorBytes = 2
          for (const e of response.tree) {
            const parts = e.path.split("/")
            const name = parts.pop()!
            const parent = parts.join("/")
            if (
              text(e.path).length > policy.maxPathBytes ||
              text(e.path).length > 0xffff ||
              parts.length > policy.maxDepth
            )
              return yield* Effect.fail(refuse("path_budget"))
            if (![...parts, name].every(segment) || !oid(e.sha) || names.has(e.path))
              return yield* Effect.fail(refuse("invalid_tree"))
            names.add(e.path)
            if (
              !(e.type === "tree" && e.mode === "040000") &&
              !(e.type === "blob" && ["100644", "100755", "120000"].includes(e.mode))
            )
              return yield* Effect.fail(refuse("unsupported_mode"))
            const siblings = groups.get(parent) ?? []
            siblings.push({ ...e, path: name })
            groups.set(parent, siblings)
            if (e.type === "tree") {
              treeIds.set(e.path, e.sha)
              if (!groups.has(e.path)) groups.set(e.path, [])
              if (treeIds.size > policy.maxTrees) return yield* Effect.fail(refuse("source_budget"))
              continue
            }
            if (
              e.size === undefined ||
              !Number.isSafeInteger(e.size) ||
              e.size < 0 ||
              e.size > policy.maxBlobBytes
            )
              return yield* Effect.fail(refuse("blob_budget"))
            total += e.size
            if (files.length >= policy.maxFiles || total > policy.maxTotalBytes)
              return yield* Effect.fail(refuse("source_budget"))
            const file = { path: e.path, sha: e.sha, size: e.size, mode: e.mode as SourceEntry["mode"] }
            descriptorBytes += text(JSON.stringify(JSON.stringify(file))).length + 1
            if (descriptorBytes > policy.maxDescriptorBytes)
              return yield* Effect.fail(refuse("descriptor_budget"))
            files.push(file)
          }
          for (const path of groups.keys()) {
            if (!treeIds.has(path)) return yield* Effect.fail(refuse("incomplete_tree"))
          }
          for (const [path, entries] of groups) {
            if (path !== "" && entries.length === 0)
              return yield* Effect.fail(refuse("unsupported_empty_directory"))
            const sha = treeIds.get(path)
            if (sha === undefined) return yield* Effect.fail(refuse("incomplete_tree"))
            yield* verify("tree", treeBytes(entries), sha)
          }
          return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        }),
      readBlob: (pin, entry) =>
        Effect.gen(function* () {
          if (
            !validPin(pin) ||
            !oid(entry.sha) ||
            !Number.isSafeInteger(entry.size) ||
            entry.size < 0 ||
            entry.size > policy.maxBlobBytes ||
            text(entry.path).length > Math.min(policy.maxPathBytes, 0xffff) ||
            !entry.path.split("/").every(segment)
          )
            return yield* Effect.fail(refuse("blob_budget"))
          const blob = yield* get(
            `${base(pin)}/git/blobs/${entry.sha}`,
            Schema.Struct({
              sha: Schema.String,
              size: Schema.Number,
              encoding: Schema.String,
              content: Schema.String,
            }),
          )
          if (
            blob.sha !== entry.sha ||
            blob.size !== entry.size ||
            blob.encoding !== "base64" ||
            blob.content.length > Math.ceil(policy.maxBlobBytes / 3) * 4 + policy.maxBlobBytes / 40
          )
            return yield* Effect.fail(refuse("invalid_blob"))
          const bytes = yield* Effect.try({
            try: () => Uint8Array.from(atob(blob.content.replace(/\n/g, "")), (c) => c.charCodeAt(0)),
            catch: () => refuse("invalid_blob"),
          })
          if (bytes.length !== entry.size) return yield* Effect.fail(refuse("invalid_blob"))
          yield* verify("blob", bytes, entry.sha)
          return bytes
        }),
    } satisfies PublicSource
  })
