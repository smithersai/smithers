/**
 * Conditional fast-forward of a GitHub branch to a proved head.
 *
 * The branch is read first and moved only when it still names the expected
 * commit, with `force: false`, so GitHub refuses anything but a fast-forward.
 * When the response to the update is lost, the branch is read again: it names
 * the new commit (the update landed), still names the old one (nothing
 * happened; retry), or names anything else (someone else moved it: diverged).
 * Nothing here ever forces a branch.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"

/**
 * Why the provider could not answer.
 *
 * @category errors
 * @since 1.0.0
 */
export class ProviderError extends Data.TaggedError("ProviderError")<{
  readonly reason: "unavailable" | "refused"
  readonly detail: string
}> {}

/**
 * The two calls settlement makes.
 *
 * @category models
 * @since 1.0.0
 */
export interface RefApi {
  /** The commit a branch names, or `null` when it does not exist. */
  readonly read: (branch: string) => Effect.Effect<string | null, ProviderError>
  /** Move a branch without force; GitHub refuses anything but a fast-forward. */
  readonly update: (branch: string, sha: string) => Effect.Effect<void, ProviderError>
}

/**
 * What one settlement did.
 *
 * @category models
 * @since 1.0.0
 */
export type Settled =
  | { readonly status: "advanced"; readonly reconciled: boolean }
  | { readonly status: "already" }
  | { readonly status: "diverged"; readonly actual: string | null }
  | { readonly status: "unknown"; readonly detail: string }

/**
 * Fast-forward `branch` from `expected` to `next`.
 *
 * @category settlement
 * @since 1.0.0
 * @throws {never}
 */
export const fastForward = (
  api: RefApi,
  branch: string,
  expected: string,
  next: string
): Effect.Effect<Settled, ProviderError> =>
  Effect.gen(function*() {
    const before = yield* api.read(branch)
    if (before === next) return { status: "already" }
    if (before !== expected) return { status: "diverged", actual: before }
    const updated = yield* Effect.result(api.update(branch, next))
    if (updated._tag === "Success") return { status: "advanced", reconciled: false }
    // The answer was lost or refused: the branch itself says what happened.
    const after = yield* api.read(branch)
    if (after === next) return { status: "advanced", reconciled: true }
    if (after === expected) return { status: "unknown", detail: updated.failure.detail }
    return { status: "diverged", actual: after }
  })

/**
 * The REST calls for one repository: `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` and
 * `PATCH /repos/{owner}/{repo}/git/refs/heads/{branch}` with `{ sha, force: false }`.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const restApi = (options: {
  readonly endpoint: string
  readonly owner: string
  readonly repo: string
  readonly token: () => string
  readonly fetch: typeof globalThis.fetch
}): RefApi => {
  const base = `${options.endpoint.replace(/\/+$/, "")}/repos/${encodeURIComponent(options.owner)}/` +
    `${encodeURIComponent(options.repo)}/git`
  const headers = () => ({
    accept: "application/vnd.github+json",
    authorization: `Bearer ${options.token()}`,
    "content-type": "application/json"
  })
  const request = (url: string, init: RequestInit) =>
    Effect.tryPromise({
      try: () => options.fetch(url, { ...init, headers: headers() }),
      catch: (cause) => new ProviderError({ reason: "unavailable", detail: String(cause) })
    })
  const branchPath = (branch: string) => branch.split("/").map(encodeURIComponent).join("/")
  return {
    read: (branch) =>
      Effect.gen(function*() {
        const response = yield* request(`${base}/ref/heads/${branchPath(branch)}`, { method: "GET" })
        if (response.status === 404) return null
        if (response.status !== 200) {
          return yield* new ProviderError({ reason: "unavailable", detail: `HTTP ${response.status}` })
        }
        const body = yield* Effect.tryPromise({
          try: () => response.json() as Promise<{ readonly object?: { readonly sha?: unknown } }>,
          catch: (cause) => new ProviderError({ reason: "unavailable", detail: String(cause) })
        })
        const sha = body.object?.sha
        if (typeof sha !== "string") return yield* new ProviderError({ reason: "unavailable", detail: "no sha" })
        return sha
      }),
    update: (branch, sha) =>
      Effect.gen(function*() {
        const response = yield* request(`${base}/refs/heads/${branchPath(branch)}`, {
          method: "PATCH",
          body: JSON.stringify({ sha, force: false })
        })
        if (response.status !== 200) {
          return yield* new ProviderError({ reason: "refused", detail: `HTTP ${response.status}` })
        }
      })
  }
}
