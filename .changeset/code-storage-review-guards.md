---
"@smthrs/effect-code-storage": minor
---

Guard branches, meter the git proxy, and hold the client to Code Storage's published contract.

Breaking changes:

- `Commit.date` is `string | undefined`. Git keeps whatever an author's clock said, and one bad date used to fail the
  whole page. A zone past 23:59 is given as the same instant in UTC.
- `GitRemoteError` has a new code, `unauthorized`, for a 401 or 403 to a request that sent a credential. It was
  `not_found`, which still covers a request that sent none.
- `GitRemote.ref` with no credential fails `unavailable` on a redirect instead of following it as a GET.
- `listFiles` with no `limit` reads a page of 1,000. It used to ask for every path at once.
- JSON over 8 MiB is `too_large`, no longer `invalid_response`.
- An `apiUrl` or `gitUrl` that isn't an absolute `http` or `https` URL, or has a credential, query or fragment, fails
  the layer with `invalid_api_url` or `invalid_git_url`.

Fixes and additions:

- `createBranch` always fails `conflict` for a branch that exists, unless `force` or the new `expectedSha` moves it.
  `expectedSha` moves it only from that commit.
- `GitRemoteError.retryAfterMillis` is the remote's `Retry-After`.
- `GitProxy.uploadPack` counts and logs every request once, whether its guest leaves, it dies, or the upstream answers
  204 or 205. `git_proxy_bytes_read` counts what it downloads.
- A branch-scoped proxy reads a negotiation of up to 32 MiB as it streams, and answers 413 past that. It also answers
  the lone flush git probes with first, so a fetch works past some 200,000 commits.
- `UploadPackOptions.servedTips` and `onAdvertise` make a branch-scoped fetch download only what is new, and let a clone
  survive its branch moving. Without them each fetch still downloads the whole branch.
- No request carries trace headers to Code Storage or a git remote.
