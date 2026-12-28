---
title: "API reference"
description: "Every export of @smthrs/effect-code-storage: the CodeStorage, GitRemote and GitProxy namespaces, their service, layers, models, errors and metrics."
---

The package root exports three namespaces and nothing else:

```ts
import { CodeStorage, GitProxy, GitRemote } from "@smthrs/effect-code-storage"
```

## `CodeStorage`

### `CodeStorage.CodeStorage`

```ts
class CodeStorage extends Context.Service<CodeStorage, Client>() {
  static readonly layer: (credentials: Credentials) => Layer.Layer<CodeStorage, CodeStorageError, HttpClient.HttpClient>
  static readonly layerConfig: Layer.Layer<CodeStorage, CodeStorageError | Config.ConfigError, HttpClient.HttpClient>
}
```

The client as a service. `layer` imports the key once; a key that doesn't
import fails the layer with `{ operation: "configure", code: "invalid_key" }`.
An `apiUrl` or `gitUrl` no request can be built on fails it with
`invalid_api_url` or `invalid_git_url`.
`layerConfig` reads its credentials with `config`.

### `CodeStorage.Client`

```ts
interface Client {
  readonly createRepo: (options: CreateRepoOptions) => Effect.Effect<CreatedRepo, CodeStorageError>
  readonly deleteRepo: (repo: string) => Effect.Effect<void, CodeStorageError>
  readonly pullUpstream: (repo: string) => Effect.Effect<void, CodeStorageError>
  readonly listFiles: (repo: string, options?: ListFilesOptions) => Effect.Effect<FilesPage, CodeStorageError>
  readonly readFile: (repo: string, options: ReadFileOptions) => Effect.Effect<FileContents, CodeStorageError>
  readonly streamFile: (repo: string, options: Omit<ReadFileOptions, "maxBytes">) => Effect.Effect<{
    readonly stream: Stream.Stream<Uint8Array, CodeStorageError>
    readonly release: Effect.Effect<void>
    readonly blobSha: string | undefined
  }, CodeStorageError>
  readonly listCommits: (repo: string, options?: ListCommitsOptions) => Effect.Effect<CommitsPage, CodeStorageError>
  readonly listBranches: (repo: string, options?: ListBranchesOptions) => Effect.Effect<BranchesPage, CodeStorageError>
  readonly listTags: (repo: string, options?: ListRefsOptions) => Effect.Effect<TagsPage, CodeStorageError>
  readonly createBranch: (repo: string, options: CreateBranchOptions) => Effect.Effect<CreatedBranch, CodeStorageError>
  readonly gitRemote: (repo: string, namespace?: RefNamespace) => Effect.Effect<GitRemote.Upstream>
}
```

- `createRepo` creates a repository, mirroring `github` when given. It is
  idempotent by name: `created` is `false` when the repository already
  existed. The same name with another upstream fails `conflict`.
- `deleteRepo(repo)` permanently retires a repository through
  `DELETE /api/repos/<repo>` with a five-minute `repo:write` token for exactly
  that repository. The API origin defaults to `https://api.<org>.code.storage`;
  the repository is encoded into one path segment. Returns `void` on acceptance;
  physical storage cleanup continues asynchronously. HTTP 404 `not_found` and
  `repository_not_found`, and HTTP 409 `repository_deleted`, remain typed
  `CodeStorageError`s. No errors are swallowed or retried. A `transport` failure
  may hide an accepted deletion. Records the `CodeStorage.deleteRepo` span,
  request outcome count and bytes read from bounded error bodies; the success
  body is released unread. Contract: [Code Storage OpenAPI](https://code.storage/docs/openapi.json),
  `repos-delete`, verified 2026-10-23.
- `pullUpstream` starts a sync and releases the success body unread. While a sync runs, calls on the
  repository fail `sync_in_progress`.
- `listFiles` lists one page of the tree. `nextCursor` is set when there is
  another page.
- `readFile` reads one file's bytes, up to `maxBytes`.
- `streamFile` returns `{ stream, blobSha, release }` without buffering or a preview cap.
  Its Effect stream consumes chunks on demand, counts consumed bytes and fails
  with `CodeStorageError` code `transport` if the body breaks off. The consumer
  owns its byte budget and cancellation. Stopping the stream cancels the body.
  A declared length mismatch at EOF fails with `invalid_response`.
  Run `release` to discard an unopened body. It does nothing after the first
  release or once consumption starts. Starting a released or previously
  consumed stream fails with `transport`.
  See [stream an original file](guides/stream-file.md).
- `listCommits` lists one page of commits, newest first.
- `listBranches` lists one page of branches, each with its head commit.
- `gitRemote` signs a five-minute `git:read` token for `repo` and returns
  `{ url: "https://<org>.code.storage/<repo>.git", authorization }`, the token
  as Basic `t:<token>` in a redacted value. The URL is built on `gitUrl` when
  the credentials set it. It sends nothing; hand the result to
  `GitProxy.uploadPack` or `GitRemote.ref`, never to a guest.
- `listTags` lists one page of tags in lexical order, each with the commit it
  names (dereferenced for an annotated tag).
- `createBranch(repo, { branch, from })` creates `branch` at the commit `from`
  names (a branch, tag or commit) with a `git:write` token, through
  `POST /api/repos/<repo>/branches/create`: no clone, no push. It answers
  `{ branch, sha }`, `sha` the commit Code Storage reports, `undefined` when it
  doesn't. A `from` it can't resolve fails `ref_not_found`. What happens to a
  branch that exists depends on two options:

  | `force`    | `expectedSha` | A branch that exists                                                                                                    |
  | ---------- | ------------- | ----------------------------------------------------------------------------------------------------------------------- |
  | not `true` | none          | Stays, and the call fails `conflict`                                                                                    |
  | not `true` | a commit      | Fast-forwards from that commit. Anywhere else it stays, and fails `conflict`; not a fast-forward, `precondition_failed` |
  | `true`     | a commit      | Moves from that commit, fast-forward or not. Anywhere else it stays, and fails `conflict`                               |
  | `true`     | none          | Moves from wherever it is                                                                                               |

  `expectedSha` must be a full commit ID. A `transport` failure or a 502 can
  hide a branch that was created or moved. Read it with `GitRemote.ref` before
  you decide: sent again, the same call then fails `conflict`.

Every API operation rejects a malformed repository name with
`invalid_argument` before it signs a token or sends HTTP: a name containing an
unpaired UTF-16 surrogate, or one with a `/`-separated segment that is empty,
`.` or `..` (`""`, `"a/../b"`, `"a//b"`, `"/a"`). A URL parser drops or
resolves those segments, so the request would reach another route.
`gitRemote` keeps its infallible public type: the same names are a defect,
`CodeStorage.CodeStorageInvalidRepository`, which carries no part of the name,
and no token is signed.

No call has a deadline. Wrap one that must end in `Effect.timeout`, which
cancels its request.

No call follows a redirect. Each request carries a signed token, and a
followed 3xx would send it to an origin the host never named, so the client
sets `redirect: "manual"` on the fetch transport and fails a 3xx answer with
code `redirect` and its status, without reading its body.

### `CodeStorage.Credentials` and `CodeStorage.config`

```ts
interface Credentials {
  readonly org: string
  readonly key: Redacted.Redacted<string>
  readonly apiUrl?: string | undefined
  readonly gitUrl?: string | undefined
}
const config: Config.Config<Credentials>
```

`key` is the organization's ES256 key as a PKCS#8 PEM; newlines escaped as
`\n`, as an environment variable often carries them, work too. `apiUrl`
defaults to `https://api.<org>.code.storage`. `gitUrl`, the origin
`gitRemote` builds its URL on, defaults to `https://<org>.code.storage`. Each
must be an absolute `http` or `https` URL with no credential, query or
fragment; a trailing slash is ignored. Each defaults on its own, so a host that points `apiUrl` at another deployment,
such as staging, sets `gitUrl` too; otherwise `gitRemote` hands out a
production URL. `config` reads `CODE_STORAGE_ORG`, `CODE_STORAGE_KEY`
(redacted) and the optional `CODE_STORAGE_API_URL` and `CODE_STORAGE_GIT_URL`.

### Options and results

```ts
interface GitHubUpstream {
  readonly owner: string
  readonly name: string
}
interface CreateRepoOptions {
  readonly name: string
  readonly defaultBranch?: string | undefined
  readonly github?: GitHubUpstream | undefined
}
interface CreatedRepo {
  readonly name: string
  readonly created: boolean
}

type RefNamespace = "default" | "ephemeral"

interface ListFilesOptions {
  readonly ref?: string | undefined
  readonly namespace?: RefNamespace | undefined
  readonly path?: string | undefined
  readonly recursive?: boolean | undefined
  readonly cursor?: string | undefined
  readonly limit?: number | undefined
}
interface FileEntry {
  readonly path: string
  readonly type: string
  readonly mode: string
}
interface FilesPage {
  readonly ref: string
  readonly paths: ReadonlyArray<string>
  readonly entries: ReadonlyArray<FileEntry>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}

interface ReadFileOptions {
  readonly path: string
  readonly ref?: string | undefined
  readonly namespace?: RefNamespace | undefined
  readonly maxBytes: number
}
interface FileContents {
  readonly bytes: Uint8Array
  readonly blobSha: string | undefined
}

interface ListCommitsOptions {
  readonly ref?: string | undefined
  readonly namespace?: RefNamespace | undefined
  readonly path?: string | undefined
  readonly cursor?: string | undefined
  readonly limit?: number | undefined
}
interface Commit {
  readonly sha: string
  readonly parentShas: ReadonlyArray<string>
  readonly message: string
  readonly authorName: string
  readonly authorEmail: string
  readonly date: string | undefined
}
interface CommitsPage {
  readonly commits: ReadonlyArray<Commit>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}

interface ListRefsOptions {
  readonly cursor?: string | undefined
  readonly limit?: number | undefined
}
interface ListBranchesOptions extends ListRefsOptions {
  readonly namespace?: RefNamespace | undefined
}
interface Branch {
  readonly name: string
  readonly sha: string
  readonly createdAt: string
}
interface BranchesPage {
  readonly branches: ReadonlyArray<Branch>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}
interface Tag {
  readonly name: string
  readonly sha: string
}
interface TagsPage {
  readonly tags: ReadonlyArray<Tag>
  readonly nextCursor: string | undefined
  readonly bytesRead: number
}

interface CreateBranchOptions {
  readonly branch: string
  readonly from: string
  readonly fromNamespace?: RefNamespace | undefined
  readonly namespace?: RefNamespace | undefined
  readonly force?: boolean | undefined
  readonly expectedSha?: string | undefined
}
interface CreatedBranch {
  readonly branch: string
  readonly sha: string | undefined
}
```

- A `ref` is a branch, a tag or a commit SHA, and defaults to the repository's
  default branch.
- `listBranches` and `listTags` send only the options given; Code Storage's
  `limit` defaults to 20. A branch's `sha` is its head commit, Code Storage's
  `head_sha`.
- Without a `defaultBranch`, Code Storage takes the GitHub repository's own for
  a mirror, and `main` for any other repository.
- `listFiles` sends a `limit` of 1,000 when you give none, or zero. Code Storage
  allows up to 5,000, and with no `limit` would answer every path at once. It
  lists all descendants of `path` unless `recursive` is `false`. `paths` lists
  blobs only; `entries` also has trees, symlinks and submodules, with `type`
  and git's six-digit `mode`.
- A commit's `message` is its subject line: Code Storage lists no bodies.
- A commit's `date` is RFC 3339, from the author's own clock. A zone past
  `23:59`, which git keeps, becomes the same instant in UTC:
  `2011-09-08T02:38:50+518:00` is `2011-08-17T12:38:50.000Z`. A date that still
  names no instant between the years 0000 and 9999 is `undefined`.
- When a listing advertises another page, it must supply a cursor different
  from the one requested. Empty pages can advance.
- Commit IDs, parent IDs, branch heads and tag targets must be nonzero
  lowercase hexadecimal Git IDs of 40 or 64 digits. A branch creation
  response may omit `commit_sha`. A branch's `createdAt` includes a calendar
  date, time with seconds and a UTC designator or numeric offset. Anything else
  fails the page with `invalid_response`.
- Both file methods require a complete HTTP 200 response without
  `Content-Range`. A partial response fails with `invalid_response`.
  For uncompressed responses, a declared length above `maxBytes` makes
  `readFile` fail `too_large` with `size` before reading the body.
  A clean EOF with a different byte count from the declared length fails
  either file method with `invalid_response`.
  For encoded responses the declared length describes the wire bytes.
  `readFile` enforces the limit on delivered chunks and reports `too_large`
  without `size` when they exceed it.
- `bytesRead` is the size of a page's answer in bytes; a file's is
  `bytes.length`. Code Storage bills outbound transfer and reports no usage
  through its API, so a host that keeps a spend budget adds these up itself.

### `CodeStorage.CodeStorageError` and `CodeStorage.isTransient`

```ts
class CodeStorageError extends Schema.TaggedError<CodeStorageError>()("@smthrs/effect-code-storage/CodeStorageError", {
  operation: "configure" | "createRepo" | "deleteRepo" | "pullUpstream" | "listFiles" | "readFile" | "listCommits" | "listBranches" | "listTags" | "createBranch",
  code: string,
  status?: number,
  retryAfterMillis?: number,
  size?: number,
  unknownCode?: string
})
const isTransient: (error: CodeStorageError) => boolean
```

- **`code`** comes from one of three places:
  - Code Storage's own code, when its problem body carries one the docs list,
    such as `sync_in_progress`, `repository_not_found` or
    `insufficient_scope`. Its `ref_guard_failed` is `conflict`, the other name
    its docs give a failed branch guard.
  - The status's generic code otherwise, such as `bad_request`, `not_found`,
    `rate_limited` or `service_unavailable`. That includes a code the docs
    don't list, which they say to treat as the status's generic code. On a
    status with no generic code in the docs' table, the server's code stands
    (the docs define it as that status's text in snake_case), or
    `http_<status>` without one.
  - One of the client's own:
    - `transport`: no answer, or a body that broke off;
    - `invalid_response` covers malformed UTF-8 or JSON, invalid metadata,
      a missing or repeated continuation cursor and partial file responses.
    - `redirect` indicates a 3xx answer or opaque redirect (status 0).
    - `too_large`: a file over `maxBytes`, or a JSON answer over 8 MiB, which a
      smaller `limit` avoids;
    - `invalid_argument`: a malformed repository name (an unpaired surrogate,
      or an empty, `.` or `..` segment), invalid `readFile` `maxBytes` (not
      a finite, non-negative safe integer) or an `expectedSha` that isn't a full
      commit ID;
    - `invalid_key`, `invalid_api_url` and `invalid_git_url`, from building the
      layer.
- **`retryAfterMillis`** is the server's `Retry-After` in milliseconds, from
  delta-seconds or an HTTP date. For a retry, `@smthrs/flow`'s `RetryPolicy`
  takes the larger of its backoff and the hint, then caps the delay at
  `maxMs` and the remaining `expirationMs`. A zero hint leaves backoff intact.
  To honor a server minimum, both limits must allow that delay.
- **`unknownCode`** is the undocumented code that `code` replaced, kept for
  diagnosis. Branch on `code`, never on `unknownCode`.
- **`message`** is `Code Storage <operation> failed: <code> (<status>)`, or
  `(<status>, unknown code <unknownCode>)`. It holds no server text: a code
  is used only when it is a snake_case identifier.
- **`isTransient`** is true for `transport`, `request_timeout`,
  `rate_limited`, `sync_in_progress`, `repository_thawing`,
  `authentication_unavailable` and HTTP 500, 502, 503 and 504.

### `CodeStorage.requests`

```ts
const requests: Metric.Counter<number>
```

`code_storage_requests` records one count per call by `operation` and `outcome` (`ok`, `defect`, `interrupted`, or the failure's code).
For `streamFile`, `readFile/ok` means the stream has been opened.

### `CodeStorage.fileTransfers`

```ts
const fileTransfers: Metric.Counter<number>
```

When a file stream ends or is released, `code_storage_file_transfers` counts
its `outcome` as `ok` on completion, `transport` on body failure,
`invalid_response` on a length mismatch or `cancelled` on early stop or release.
This count and streamed byte counts use the registry that opened
the file, even when another context reads it.

### `CodeStorage.bytesRead`

```ts
const bytesRead: Metric.Counter<number>
```

`code_storage_bytes_read`: response body bytes received, by `operation`, counted as each chunk arrives. It includes an error's problem body and a body cut at its cap or broken off. A file refused by its declared size counts nothing. Add [`GitProxy.bytesRead`](#gitproxybytesread) for what clones and fetches download: together they estimate Code Storage's outbound transfer charge.

### `CodeStorage.Operation`

```ts
type Operation =
  | "configure"
  | "createRepo"
  | "deleteRepo"
  | "pullUpstream"
  | "listFiles"
  | "readFile"
  | "listCommits"
  | "listBranches"
  | "listTags"
  | "createBranch"
```

## `GitRemote`

### `GitRemote.head`

```ts
const head: (remote: string | Upstream) => Effect.Effect<Head, GitRemoteError, HttpClient.HttpClient>
interface Head {
  readonly sha: string
  readonly branch: string | undefined
}
```

- **What it reads:** the HEAD of the git remote at `remote`, such as
  `https://github.com/octocat/Spoon-Knife.git`. It sends
  `GET <remote>/info/refs?service=git-upload-pack` with no credential, or, for
  an `Upstream`, with its credential.
- **How much it reads:** only the start of the answer, up to the first ref
  line, and never more than 64 KiB. An answer whose first ref line doesn't
  arrive inside 64 KiB fails `too_large`.
- **`branch`:** the target of `symref=HEAD:refs/heads/<branch>`, or
  `undefined` when HEAD is detached. Any name git allows reads back exactly,
  `日本語` and emoji included: packets are framed by their byte lengths, and
  each one is decoded only once it is whole.
- **`sha`:** a SHA-1 or a SHA-256 commit id.

### `GitRemote.Upstream` and `GitRemote.ref`

```ts
interface Upstream {
  readonly url: string
  readonly authorization?: Redacted.Redacted<string> | undefined
}
const ref: (upstream: Upstream, branch: string) => Effect.Effect<string, GitRemoteError, HttpClient.HttpClient>
```

- **`Upstream`:** a remote's smart HTTP base and the `Authorization` value the
  host adds to every request it sends there.
- **`ref`:** the commit `refs/heads/<branch>` points at. It asks git protocol
  v2's `ls-refs` for that ref (`POST <url>/git-upload-pack`, `Git-Protocol:
  version=2`, `ref-prefix refs/heads/<branch>`) with the credential, so a
  remote with many pull request refs answers in one line. It reads the answer
  one packet at a time as it arrives and stops at the branch's line, or at the
  flush that ends the answer, when the remote has no such branch
  (`ref_not_found`). Reading costs time linear in the answer however the
  network cuts it, and stops at 1 MiB: an answer that reaches that cap before
  the branch's line or the flush fails `too_large`. A branch whose
  `ref-prefix` line passes git's largest pkt-line (65,520 bytes, so a branch
  over 65,493 UTF-8 bytes) fails `invalid_argument` and sends nothing.
- Both Git readers expect HTTP 200 and the exact upload-pack media type,
  ignoring case and media type parameters. Discovery requires the exact
  upload-pack service line. A null object ID in a ref listing is invalid.
- **Redirects:** `ref` never follows one, and `head` doesn't when it has a
  credential. A 3xx or opaque redirect (status 0) is then `unavailable`. `head`
  with no credential leaves redirects to the transport, as `git clone` follows
  a renamed repository. Use the new URL for `ref`: a followed 301 would turn
  its POST into a GET.

### `GitRemote.GitRemoteError`

```ts
class GitRemoteError extends Schema.TaggedError<GitRemoteError>()("@smthrs/effect-code-storage/GitRemoteError", {
  code:
    | "not_found"
    | "unauthorized"
    | "empty"
    | "ref_not_found"
    | "unavailable"
    | "transport"
    | "too_large"
    | "invalid_response"
    | "invalid_argument",
  status?: number,
  retryAfterMillis?: number
})
```

`retryAfterMillis` is the remote's `Retry-After` in milliseconds, when it sent
one with a failing status.

| `code`             | Meaning                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| `not_found`        | The remote answered 404, or 401 or 403 with no credential sent, as GitHub does for a private repository |
| `unauthorized`     | The remote refused the credential it was sent, with 401 or 403. The repository may well exist           |
| `empty`            | The remote has no HEAD: no commits, or refs but no HEAD                                                 |
| `ref_not_found`    | `ref` only: the remote has no such branch                                                               |
| `unavailable`      | Any other failing status, in `status`                                                                   |
| `transport`        | No answer, or the answer broke off                                                                      |
| `too_large`        | The answer reached the read's cap (64 KiB for `head`, 1 MiB for `ref`) before it said what was asked    |
| `invalid_response` | Not an upload-pack advertisement or `ls-refs` answer, malformed, or a line it needed isn't UTF-8        |
| `invalid_argument` | `ref` only: the branch is too long for one pkt-line. Nothing is sent                                    |

### `GitRemote.requests`

```ts
const requests: Metric.Counter<number>
```

`git_remote_requests`: one count per `head` or `ref`, by `outcome` (`ok`, `defect`, `interrupted`, or the failure's code). Each call is also one span, `GitRemote.head` or `GitRemote.ref`, with the attribute `git.remote`.

## `GitProxy`

### `GitProxy.uploadPack`

```ts
type Source = "proxy" | "upstream"

interface Observation {
  readonly service: Service | "refused"
  readonly source: Source
  readonly outcome: string
  readonly status: number
}

interface UploadPackOptions {
  readonly responseScope?: Scope.Scope | undefined
  readonly onResponse?: ((observation: Observation) => void) | undefined
  readonly servedTips?: ReadonlyArray<string> | undefined
  readonly onAdvertise?: ((tip: string) => void) | undefined
}

const uploadPack: (
  request: HttpServerRequest.HttpServerRequest,
  upstream: GitRemote.Upstream,
  branch?: string,
  options?: UploadPackOptions
) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpClient.HttpClient>
```

- **What it admits:** `GET <path>/info/refs?service=git-upload-pack` and
  `POST <path>/git-upload-pack`, whatever `<path>` is. Additional query
  parameters are refused. Anything else is 403 and
  nothing is sent.
- **What it sends:** the same request to `upstream.url`, with only the guest's
  `Content-Type`, `Content-Encoding`, `Accept` and `Git-Protocol` headers and
  the upstream's `Authorization`. It adds `Accept-Encoding: identity`, and no
  trace headers. The request body streams through.
- **What it answers:** the upstream's status and body, with only its
  `Content-Type` and `Cache-Control`. It asks for `Accept-Encoding: identity`
  and never passes `Content-Encoding` on: the host's `fetch` decodes a
  compressed answer (GitHub gzips `info/refs`). No answer is 502. It waits as
  long as the upstream does; the host sets any deadline.
- **Redirects:** it never follows one, which would carry the credential to an
  origin the host never chose. An upstream that answers 3xx is a bodyless 502
  to the guest.
- A host that might drop a response before streaming
  can supply `options.responseScope`. Closing that scope before the body
  starts cancels the upstream response and records `broken`. Keep this scope
  open until the server starts the body or discards it. Once streaming
  begins, the consumer owns cancellation.
- **Observations:** when `options.onResponse` is passed, `uploadPack` reports a
  bounded `{ service, source, outcome, status }` receipt immediately before
  returning response headers (for proxy refusals/errors or upstream responses),
  never leaking URLs, paths, headers, bodies, or credentials. Observer errors
  are ignored.

### `GitProxy.classify`

```ts
type Service = "info-refs" | "upload-pack"
const classify: (method: string, url: string) => Service | undefined
```

Which service a request asks for, or `undefined` when `uploadPack` refuses it.

### `GitProxy.requests`

```ts
const requests: Metric.Counter<number>
```

`git_proxy_requests`: one count per request, by `service` (`info-refs`,
`upload-pack` or `refused`) and `outcome`:

| `outcome`            | The request                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `ok`                 | Was answered in full                                                                         |
| `refused`            | Asked for something the proxy never allows                                                   |
| `4xx`, `5xx`         | Got that class of status from the upstream                                                   |
| `transport`          | Got no answer from the upstream                                                              |
| `redirect`           | Got a redirect, which isn't followed                                                         |
| `broken`             | Got an answer that broke off, or that the guest stopped reading or never read                |
| `interrupted`        | Ended when the guest left, before there was an answer                                        |
| `defect`             | Died of a bug                                                                                |
| `not_advertised`     | Scoped: wanted a commit that isn't the branch's tip. The branch moved, or someone is probing |
| `too_large`          | Scoped: sent a negotiation past its limit                                                    |
| `unsupported_format` | Scoped: named a branch with a SHA-256 tip                                                    |

A scoped branch lookup failure records its
`GitRemoteError` code, such as `ref_not_found` or `unavailable`, while the
guest still receives HTTP 502. The count and the log line run with the request's services,
whichever services the server streams the body with. Each request is also one span,
`GitProxy.uploadPack`, annotated with `git.proxy.service` and
`http.response.status_code` before the headers are returned. The span ends at
the headers; one log line, `git.proxy`, records the service, outcome, status,
upstream `bytes` and duration through the end of the body. A request that is
`interrupted` or a `defect` has no status.

### `GitProxy.bytesRead`

```ts
const bytesRead: Metric.Counter<number>
```

`git_proxy_bytes_read`: upstream response body bytes received, by `service`,
counted as each chunk arrives, so a transfer that breaks off counts what came.
The one-line branch lookup of a scoped request isn't counted.

### Ref namespaces

`RefNamespace` is `"default" | "ephemeral"`. `ListBranchesOptions` extends
`ListRefsOptions` with optional `namespace`. `ListFilesOptions`,
`ReadFileOptions`, and `ListCommitsOptions` also accept `namespace`.
`CreateBranchOptions.namespace` selects the destination and `fromNamespace`
selects the source. Omitted options use the default namespace. `force` maps to
the provider's `force` ("Allow non-fast-forward updates when recreating an
existing named branch"): Smithers moves a conversation's ephemeral ref to the
commit its published GitHub branch reached this way.

The [provider OpenAPI](https://code.storage/docs/openapi.json) maps these to
`ephemeral` on reads, `base_is_ephemeral` and `target_is_ephemeral` on create.
`gitRemote(repo, "ephemeral")` appends `+ephemeral` before `.git` after encoding
the repository path; signing still scopes the token to `repo`.

### Branch-scoped sandbox access

Pass `branch` to `GitProxy.uploadPack(request, upstream, branch)` when a
namespace contains refs with different access policies. Discovery synthesizes
only HEAD and `refs/heads/<branch>`; even a protocol-v2 discovery request
receives a valid protocol-v0 advertisement. No upstream ref list or capability
list reaches the guest. The namespace remains part of the host's `upstream`.

Scoped access uses Git's default SHA-1 format. A 64-digit tip returns 502
before the proxy advertises a branch or forwards a pack request. The proxy
does not negotiate SHA-256 with the upstream.

Scoped upload-pack accepts protocol-v0 pkt-lines with or without a terminal
LF on each text packet, uncompressed or with
`Content-Encoding: gzip` or `x-gzip`. The request is checked as it streams: at
most 32 MiB of decoded bytes, enough for a branch of about 7 million commits,
and at most 1 MiB of it sent on. A larger one returns 413; malformed gzip, 403.
The proxy itself answers the lone flush git probes with before a request over
its `http.postBuffer`.
Every want must equal the selected branch's current tip, or be one of
`servedTips`. Have lines are removed unless the host served them, preventing
private-object ACK probes. The accepted capabilities are side-band-64k,
ofs-delta and, for a guest with `servedTips`, multi_ack_detailed. Unknown
commands, v2 command bodies, malformed frames, trailing bytes, shallow/filter
requests and unsupported content encodings return 403. Shallow and partial
clones are unsupported. A failed host ref lookup returns 502, and an invalid
branch name is refused before any upstream call.

### Incremental fetches

Without `servedTips`, the upstream never learns what the guest already has:

- each `git fetch` that finds a new commit downloads the whole branch again;
- a clone or fetch whose branch moves between its two requests fails with 403,
  counted as `not_advertised`. Running it again works.

To avoid both, keep each tip `onAdvertise` reports, for that guest and that
branch, and pass them back:

```ts
const response = GitProxy.uploadPack(request, upstream, branch, {
  servedTips: await tips.of(guest, branch),
  onAdvertise: (tip) => tips.add(guest, branch, tip)
})
```

Discovery then offers `multi_ack_detailed`, and the upstream sees the haves in
`servedTips`, so it packs only what is new. Pass only tips you served to that
same guest on that same branch. The upstream's answer tells the guest whether it
has each one, and the guest may fetch any of them, even after a force push
removed it from the branch. The upstream must support `multi_ack_detailed`, as
`git upload-pack` does. Code Storage's support hasn't been checked: run
`test/Live.test.ts` with an organization's key first.
