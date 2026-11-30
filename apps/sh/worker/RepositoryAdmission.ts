import { Effect, Metric } from "effect"
import { ForbiddenError } from "../src/protocol/Errors.ts"

/** Only publicly disclosable team-approved slugs belong here. This grants no source or drive permission. */
export interface RepositoryAdmission {
  readonly isApproved: (org: string, repo: string) => boolean
  readonly canProvision: (actor: string) => boolean
}

export const canonicalSlug = (org: unknown, repo: unknown): string | undefined => {
  if (typeof org !== "string" || typeof repo !== "string") return undefined
  const owner = org.trim().toLowerCase()
  const name = repo.trim().toLowerCase().replace(/\.git$/, "")
  return /^[a-z0-9][a-z0-9-]{0,38}$/.test(owner) && /^[a-z0-9._-]{1,100}$/.test(name) && name !== "." && name !== ".."
    ? `${owner}/${name}`
    : undefined
}

export const repositoryAdmission = (publicApprovedSlugs = "", provisioners: ReadonlySet<string> = new Set()): RepositoryAdmission => {
  const approved = new Set(publicApprovedSlugs.split(",").flatMap((entry) => {
    const parts = entry.trim().split("/")
    const slug = parts.length === 2 ? canonicalSlug(parts[0], parts[1]) : undefined
    return slug ? [slug] : []
  }))
  const trustedProvisioners = new Set([...provisioners].map((actor) => actor.toLowerCase()))
  return { canProvision: (actor) => trustedProvisioners.has(actor.toLowerCase()), isApproved: (org, repo) => {
    const slug = canonicalSlug(org, repo)
    return slug !== undefined && approved.has(slug)
  } }
}

export const noRepositoryAdmission = repositoryAdmission()
const admissionChecks = Metric.counter("smithers_sh_repository_admission", { incremental: true })

export const requireRepositoryAdmission = (
  admission: RepositoryAdmission,
  org: string,
  repo: string,
): Effect.Effect<void, ForbiddenError> => Effect.gen(function* () {
  const approved = admission.isApproved(org, repo)
  yield* Metric.update(Metric.withAttributes(admissionChecks, { outcome: approved ? "approved" : "not_added" }), 1)
  if (!approved) {
    yield* Effect.logInfo("sh.repository_admission").pipe(Effect.annotateLogs({ outcome: "not_added" }))
    return yield* Effect.fail(new ForbiddenError({ code: "repository_not_added", message: "Repository not added." }))
  }
}).pipe(Effect.withSpan("sh.repository_admission"))
