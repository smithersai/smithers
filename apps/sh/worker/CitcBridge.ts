import { Effect } from "effect"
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
  handleHubRequest(request, {
    authSecret: deriveCitcHubSecret(options.sessionSecret),
    ...(options.verifiedActor ? { verifiedActor: normalizeCitcActor(options.verifiedActor) } : {}),
    storageBackend: options.storageBackend,
  })

/**
 * Idempotently ensure a `smithers.sh` sandbox (and its repository, when `kind === "repo"`)
 * exists in Layer 1 CitC Hub so `/s/<org>/<repo>` is immediately mountable by `sfsd`.
 */
export const ensureCitcSandbox = (
  actorLogin: string,
  sandbox: Sandbox,
): Effect.Effect<void, never, Hub> =>
  Effect.gen(function* () {
    const actor = normalizeCitcActor(actorLogin)
    const hub = yield* Hub
    const mounts: Array<{ readonly repoId: string; readonly ref?: string }> = []

    if (sandbox.repo) {
      const org = sandbox.repo.org
      const name = sandbox.repo.repo
      const repoId = `${org}/${name}`

      // Create the repo idempotently if not yet registered in Layer 1 Hub
      const created = yield* hub
        .createRepo({
          actor,
          org,
          name,
          visibility: "public",
          defaultBranch: sandbox.repo.defaultBranch || "main",
        })
        .pipe(Effect.ignore)
      void created

      // Seed an initial README.md commit if the default ref has an empty tree
      const defaultBranch = sandbox.repo.defaultBranch || "main"
      const refCheck = yield* hub.resolveRef(actor, repoId, defaultBranch).pipe(Effect.result)
      const isEmptyTree =
        refCheck._tag === "Failure"
          ? true
          : (yield* hub
              .getTree(actor, repoId, refCheck.success.commitId)
              .pipe(Effect.map((entries) => entries.length === 0), Effect.catch(() => Effect.succeed(false))))
      if (isEmptyTree) {
        const readmeBytes = new TextEncoder().encode(
          `# ${repoId}\n\nMounted via Smithers CitC virtual monorepo (\`/s/${repoId}\`).\n`,
        )
        const readmeSha = yield* hub.putBlob(actor, readmeBytes).pipe(Effect.orDie)
        yield* hub
          .commit({
            actor,
            repoId,
            targetRef: defaultBranch,
            message: `chore: initialize ${repoId} virtual monorepo root`,
            delta: [
              {
                path: "README.md",
                op: "put",
                mode: 0o100644,
                size: readmeBytes.byteLength,
                sha256: readmeSha,
              },
            ],
          })
          .pipe(Effect.ignore)
      }

      mounts.push({ repoId, ref: defaultBranch })
    }

    yield* hub
      .createSandbox({
        actor,
        sandboxId: sandbox.id,
        mounts,
      })
      .pipe(Effect.ignore)
  }).pipe(Effect.catchCause(() => Effect.void))

/**
 * Idempotently fork a Layer 1 CitC sandbox overlay in O(dirty) when `forkSandbox` runs.
 */
export const forkCitcSandbox = (
  actorLogin: string,
  sourceSandboxId: string,
  newSandbox: Sandbox,
): Effect.Effect<void, never, Hub> =>
  Effect.gen(function* () {
    const actor = normalizeCitcActor(actorLogin)
    const hub = yield* Hub
    const forked = yield* hub
      .forkSandbox({
        actor,
        sourceSandboxId,
        newSandboxId: newSandbox.id,
      })
      .pipe(Effect.result)
    if (forked._tag === "Failure") {
      yield* ensureCitcSandbox(actorLogin, newSandbox)
    }
  }).pipe(Effect.catchCause(() => Effect.void))
