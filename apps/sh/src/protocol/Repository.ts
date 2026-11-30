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

export const isRepositoryOwnerRoute = (owner: string): boolean => !RESERVED_TOP_LEVEL.has(owner.toLowerCase())

export const canonicalSlug = (org: unknown, repo: unknown): string | undefined => {
  if (typeof org !== "string" || typeof repo !== "string") return undefined
  const owner = org.trim().toLowerCase()
  const name = repo.trim().toLowerCase().replace(/\.git$/, "")
  return /^[a-z0-9][a-z0-9-]{0,38}$/.test(owner) && /^[a-z0-9._-]{1,100}$/.test(name) && name !== "." && name !== ".."
    ? `${owner}/${name}`
    : undefined
}
