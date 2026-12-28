# `@smthrs/effect-code-storage`

## 0.1.0 (unreleased)

### Fixed

- `createBranch` guards the branch with `expected_target_sha`, so one that
  exists always fails `conflict`. Without the guard Code Storage could move it
  and answer success.
- One commit whose author date has an impossible zone, such as `+518:00`, no
  longer fails its whole page. `Commit.date` is that instant in UTC, or
  `undefined` when there is none.
- `listFiles` with no `limit` asks for 1,000 paths, as documented, instead of
  every path at once. JSON over 8 MiB is `too_large`, no longer
  `invalid_response`.
- A remote that refuses the credential it was sent is `unauthorized`, no longer
  `not_found`. `GitRemoteError` carries `retryAfterMillis`.
- `GitRemote.ref` with no credential never follows a redirect, which turned its
  POST into a GET.
- An `apiUrl` or `gitUrl` no request can be built on fails the layer with
  `invalid_api_url` or `invalid_git_url`. It used to fail every call with the
  transient `transport`.
- `GitProxy.uploadPack` counts and logs a request that ends before its answer,
  as `interrupted` or `defect`, and an upstream 204 or 205, whose connection it
  now releases.
- The scoped proxy checks a negotiation as it streams, up to 32 MiB, and answers
  the flush git probes with before a request over 1 MiB. A fetch on a branch of
  more than some 200,000 commits no longer fails. One past the limit is 413 and
  `too_large`.
- No request carries `traceparent` or `b3` to Code Storage or a git remote.
- File downloads expose `release` to discard unstarted bodies. Proxy hosts can
  supply `responseScope` for responses they might discard. Scoped branch
  lookup failures report their remote error code while preserving HTTP 502.
- Listing responses reject repeated continuation cursors, malformed UTF-8,
  invalid commit IDs and invalid timestamps.
- File reads reject partial responses and enforce preview limits on decoded
  bytes. Discarded bodies are released unread. Streamed bytes and transfer
  outcomes are recorded in the opening metric registry.
- Smart HTTP reads stop at the exact packet budget, validate service and
  media types and classify opaque redirects as unavailable. Discovery rejects
  extra parameters. The scoped proxy accepts optional packet newlines and
  rejects SHA-256 tips before advertising them.
- `gitRemote` builds its URL on the new `Credentials.gitUrl`
  (`CODE_STORAGE_GIT_URL`), so a host on another deployment no longer gets a
  production git URL with a freshly signed token. It defaults to
  `https://<org>.code.storage`, as before.
- An `apiUrl` (`CODE_STORAGE_API_URL`) with a trailing slash no longer sends
  every request to `//api/repos`. `gitUrl` already accepted one.
- A repository name with an empty, `.` or `..` segment fails
  `invalid_argument` before a token is signed or a request sent, and is a
  `CodeStorageInvalidRepository` defect for `gitRemote`. `deleteRepo("")` no
  longer sends `DELETE /api/repos`.
- Requests that carry a token or credential never follow a redirect. A 3xx is
  `CodeStorageError` code `redirect`, `GitRemoteError` code `unavailable`, and
  a bodyless 502 from `GitProxy.uploadPack` counted as outcome `redirect`.
- `GitRemote.ref` fails `invalid_argument`, sending nothing, for a branch too
  long for one pkt-line (65,520 bytes), instead of sending a corrupt length.
- `GitProxy.uploadPack` records the end of a body with the request's logger,
  metric registry and clock when the server streams it with other services.

- Branch-scoped fetches now accept Git's gzip negotiation requests after a
  repository grows beyond a few dozen commits, keeping the 1 MiB limit on
  decoded bytes and the same branch checks.

### Added

- `CreateBranchOptions.expectedSha` moves a branch only from the commit you last
  saw it at.
- `UploadPackOptions.servedTips` and `onAdvertise` make a scoped guest's fetch
  incremental, and let its clone survive the branch moving. A want that isn't
  the tip counts as `not_advertised`.
- `git_proxy_bytes_read` counts what the proxy downloads, and its log line
  names each request's `bytes`.
- `CodeStorage.CodeStorage`: the Code Storage client as a service, with
  `layer(credentials)` and `layerConfig` (`CODE_STORAGE_ORG`,
  `CODE_STORAGE_KEY`, `CODE_STORAGE_API_URL`).
- `createRepo` (with a public GitHub upstream), `pullUpstream`, `listFiles`,
  `readFile` (capped at `maxBytes`) and `listCommits`, on the documented
  `/api/repos/...` routes.
- Per-request ES256 tokens signed with WebCrypto: one repository, the one
  scope the call needs, five minutes long.
- `CodeStorageError` with Code Storage's stable `code`, the HTTP status and
  `Retry-After`, never its free-text detail; `isTransient`.
- `GitRemote.head`: a git remote's HEAD commit and branch over smart HTTP,
  with no credential, reading at most the first ref line and 64 KiB. Packets
  are framed by bytes, so a non-ASCII branch reads back exactly; a service or
  HEAD line that isn't UTF-8 is `invalid_response`.
- One span and one count per call: `code_storage_requests` and
  `git_remote_requests`.
- `code_storage_bytes_read` by `operation`, and `bytesRead` on each page: the
  outbound transfer Code Storage bills, which its API doesn't report.
- `CodeStorageError.retryAfterMs` is now `retryAfterMillis`. The flow's
  `RetryPolicy` uses it as a floor under backoff within the policy maximum
  and remaining expiration.
- An undocumented error code becomes its status's generic code, as the docs
  say, and stays on the error as `unknownCode`.
