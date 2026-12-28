import { revision as smithersRevision } from "../../../factory-site/recordings/smithers-tree.json"
import { revision as tevmRevision } from "../../../factory-site/recordings/tevm-tree.json"
import { canonicalSlug, isPublicOwner, isRepositoryOwnerRoute } from "./Repository.ts"

// A published recording identifies the generator only. Never infer a target
// commit, a green build or a live feed from the existence of this snapshot.
export const recordings = [
  { owner: "smithersai", project: "smithers", revision: smithersRevision },
  { owner: "evmts", project: "tevm", revision: tevmRevision },
] as const

export const hasProfilePath = (owner: string) => isPublicOwner(owner) && isRepositoryOwnerRoute(owner)
  && !["host", "cloud", "pricing", "ci", "open-source", "agents", "brand", "flows", "settings", "bug"].includes(owner.toLowerCase())
export const profilePath = (owner: string) => (hasProfilePath(owner) ? "/" : "/app/owners/") + encodeURIComponent(owner)
export const repositoryPath = (owner: string, name: string) =>
  (isRepositoryOwnerRoute(owner) ? "/" : "/app/repos/") + encodeURIComponent(owner) + "/" + encodeURIComponent(name)

export const repositoryViews = (owner: string, name: string) => {
  const slug = canonicalSlug(owner, name)
  if (!slug || slug !== (owner + "/" + name).toLowerCase()) return undefined
  const recording = recordings.find(({ owner, project }) => slug === owner + "/" + project || slug === owner + "/" + project + "-factory")
  const target = recording ? recording.owner + "/" + recording.project : slug
  const dashboard = "https://factory.smithers.sh/" + target + "/-/factory"
  return {
    slug,
    code: "https://github.com/" + slug,
    terminal: repositoryPath(owner, name) + "#terminal",
    factory: recording ? "https://factory.smithers.sh/" + recording.project : dashboard,
    dashboard,
    recording,
  }
}
