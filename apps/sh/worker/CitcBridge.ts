import { Effect } from "effect"
import { ForbiddenError, HubTransportError } from "../src/protocol/Errors.ts"
import { admittedCitcHub } from "./CitcAdmission.ts"
import { noRepositoryAdmission, requireRepositoryAdmission, type RepositoryAdmission } from "./RepositoryAdmission.ts"
import type { Sandbox } from "../src/protocol/Schemas.ts"
import {
  handleHubRequest,
  Hub,
  sha256Hex,
  signAuthToken,
} from "./citc/index.ts"

/**
 * Derive a domain-separated 64-character hex signing key for Layer 1 CitC Hub tokens
 * (`sh1.<payload>.<hmac>`) from `SESSION_SECRET` so Hub bearer tokens and browser
 * session cookies never reuse the same raw HMAC secret.
 */
export const deriveCitcHubSecret = (sessionSecret: string): string =>
  sha256Hex(new TextEncoder().encode(`smithers-citc-hub-v1:${sessionSecret}`))

/**
 * Sanitize a smithers.sh login into a valid `@smithers/hub` actor identifier
 * matching `/^[A-Za-z0-9._@:-]{1,128}$/`.
 */
export const normalizeCitcActor = (login: string): string => {
  const cleaned = login.trim().replace(/[^A-Za-z0-9._@:-]/g, "-").slice(0, 128)
  return cleaned.length > 0 ? cleaned : "smithers"
}

/**
 * Mint a signed HMAC-SHA256 `@smithers/hub` bearer token (`sh1.<payload>.<hmac>`)
 * usable directly by `sfs` / `sfsd` inside Cloudflare Containers or on local machines.
 */
export const mintCitcToken = (
  sessionSecret: string,
  actor: string,
  repos?: ReadonlyArray<string>,
  ttlMs = 24 * 60 * 60 * 1000,
): string => {
  const now = Date.now()
  const hubSecret = deriveCitcHubSecret(sessionSecret)
  return signAuthToken(hubSecret, {
    actor: normalizeCitcActor(actor),
    iatMs: now,
    expMs: now + ttlMs,
    ...(repos && repos.length > 0 ? { repos } : {}),
  })
}

export interface CitcHttpBridgeOptions {
  readonly admission?: RepositoryAdmission
  readonly sessionSecret: string
  readonly verifiedActor?: string
  readonly storageBackend: string
}

/**
 * Dispatch an HTTP request targeting `/api/hub/v1/*` or `/v1/*` into the
 * Effect-native Layer 1 CitC Hub (`@smithers/hub`).
 */
export const handleCitcHubHttp = (
  request: Request,
  options: CitcHttpBridgeOptions,
): Effect.Effect<Response, never, Hub> =>
  Effect.gen(function* () {
    const hub = yield* Hub
    return yield* handleHubRequest(request, {
    authSecret: deriveCitcHubSecret(options.sessionSecret),
    ...(options.verifiedActor ? { verifiedActor: normalizeCitcActor(options.verifiedActor) } : {}),
    storageBackend: options.storageBackend,
    }).pipe(Effect.provideService(Hub, admittedCitcHub(hub, options.admission ?? noRepositoryAdmission)))
  })

const hostingRefusal = () => new ForbiddenError({ code: "repository_not_added", message: "Repository not added." })

/** Opening only verifies real storage; an explicit operator provisions separately through the Hub API. */
export const prepareCitcRepository = (
  actorLogin: string,
  org: string,
  name: string,
  admission: RepositoryAdmission,
): Effect.Effect<void, ForbiddenError | HubTransportError, Hub> => Effect.gen(function* () {
  yield* requireRepositoryAdmission(admission, org, name)
  const actor = normalizeCitcActor(actorLogin)
  const hub = admittedCitcHub(yield* Hub, admission)
  const visible = yield* hub.listRepos(actor).pipe(Effect.mapError((error) =>
    error._tag === "HubPermissionError" || error._tag === "HubNotFoundError"
      ? hostingRefusal()
      : new HubTransportError({ message: "Repository service unavailable.", status: 503 }),
  ))
  const repoId = `${org.trim().toLowerCase()}/${name.trim().toLowerCase().replace(/\.git$/, "")}`
  if (!visible.some((repo) => repo.id === repoId)) return yield* Effect.fail(hostingRefusal())
  yield* hub.getPublicSandboxCommit(actor, `main-${org.trim().toLowerCase()}-${name.trim().toLowerCase().replace(/\.git$/, "")}`, repoId).pipe(Effect.mapError((error) =>
    error._tag === "HubStorageError" ? new HubTransportError({ message: "Repository service unavailable.", status: 503 }) : hostingRefusal(),
  ))
})

/** Mount only a real admitted repository; never grant the opening visitor a storage role. */
export const ensureCitcSandbox = (
  actorLogin: string,
  sandbox: Sandbox,
  admission: RepositoryAdmission = noRepositoryAdmission,
): Effect.Effect<void, ForbiddenError | HubTransportError, Hub> => Effect.gen(function* () {
  const actor = normalizeCitcActor(actorLogin)
  const hub = admittedCitcHub(yield* Hub, admission)
  const mounts: Array<{ readonly repoId: string; readonly ref?: string }> = []
  if (sandbox.repo) {
    yield* prepareCitcRepository(actorLogin, sandbox.repo.org, sandbox.repo.repo, admission)
    mounts.push({ repoId: `${sandbox.repo.org}/${sandbox.repo.repo}`, ref: sandbox.repo.defaultBranch })
  }
  if (sandbox.isMain) {
    if (!sandbox.repo || sandbox.id !== `main-${sandbox.repo.org.toLowerCase()}-${sandbox.repo.repo.toLowerCase()}`) return yield* Effect.fail(hostingRefusal())
    // This capability returns only committed public state; legacy owner names and private overlays stay opaque.
    yield* hub.getPublicSandboxCommit(actor, sandbox.id, `${sandbox.repo.org}/${sandbox.repo.repo}`).pipe(Effect.mapError(hostingRefusal))
    return
  }
  const found = yield* Effect.result(hub.getSandbox(actor, sandbox.id))
  if (found._tag === "Success") {
    const existing = found.success
    if (sandbox.repo && (existing.mounts.length !== 1 || existing.mounts[0]!.repoId !== `${sandbox.repo.org}/${sandbox.repo.repo}`)) return yield* Effect.fail(hostingRefusal())
    return
  }
  if (found.failure._tag !== "HubNotFoundError" || actor !== normalizeCitcActor(sandbox.ownerLogin)) return yield* Effect.fail(hostingRefusal())
  yield* hub.createSandbox({ actor, sandboxId: sandbox.id, mounts }).pipe(Effect.mapError(hostingRefusal))
})

export const forkCitcSandbox = (
  actorLogin: string,
  sourceSandboxId: string,
  newSandbox: Sandbox,
  admission: RepositoryAdmission = noRepositoryAdmission,
): Effect.Effect<void, ForbiddenError | HubTransportError, Hub> => Effect.gen(function* () {
  if (newSandbox.repo) yield* requireRepositoryAdmission(admission, newSandbox.repo.org, newSandbox.repo.repo)
  const actor = normalizeCitcActor(actorLogin)
  const hub = admittedCitcHub(yield* Hub, admission)
  if (newSandbox.repo && sourceSandboxId === `main-${newSandbox.repo.org.toLowerCase()}-${newSandbox.repo.repo.toLowerCase()}`) {
    const source = yield* hub.getPublicSandboxCommit(actor, sourceSandboxId, `${newSandbox.repo.org}/${newSandbox.repo.repo}`).pipe(Effect.mapError(hostingRefusal))
    yield* hub.createSandbox({ actor, sandboxId: newSandbox.id, mounts: [{ repoId: source.repoId, commitId: source.commitId }] }).pipe(Effect.mapError(hostingRefusal))
    return
  }
  yield* hub.forkSandbox({ actor, sourceSandboxId, newSandboxId: newSandbox.id }).pipe(Effect.mapError(hostingRefusal))
})
