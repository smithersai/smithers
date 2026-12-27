const RESERVED_TOP_LEVEL = new Set([
  "api",
  "auth",
  "docs",
  "changelogs",
  "assets",
  "app",
  "sw.js",
  "favicon.ico",
])

export const isPublicOwner = (owner: string) => /^[a-z0-9](?:-?[a-z0-9]){0,38}$/i.test(owner) && owner.length <= 39

export const isRepositoryOwnerRoute = (owner: string): boolean => !RESERVED_TOP_LEVEL.has(owner.toLowerCase())

export const canonicalSlug = (org: unknown, repo: unknown): string | undefined => {
  if (typeof org !== "string" || typeof repo !== "string") return undefined
  const owner = org.trim().toLowerCase()
  const name = repo.trim().toLowerCase().replace(/\.git$/, "")
  return /^[a-z0-9][a-z0-9-]{0,38}$/.test(owner) && /^[a-z0-9._-]{1,100}$/.test(name) && name !== "." && name !== ".."
    ? `${owner}/${name}`
    : undefined
}

/** A hosting form selects an internal repository route. Never navigate to the supplied URL. */
export const hostingRepositorySlug = (input: string): string | undefined => {
  const value = input.trim()
  const url = /^https:\/\/github\.com(?::443)?\/([^?#]*)/i.exec(value)
  const match = /^([^/\s]+)\/([^/\s]+)\/?$/.exec(url?.[1] ?? value)
  if (!match) return undefined
  return canonicalSlug(match[1], match[2])
}
