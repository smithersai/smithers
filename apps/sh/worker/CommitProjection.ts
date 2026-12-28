import type { CommitInfo } from "../src/protocol/Schemas.ts"

/** Storage refreshes the first matching local entry. New commits retain receipt order. */
export function projectCommits(local: readonly CommitInfo[], receipts: readonly CommitInfo[]): CommitInfo[] {
  const commits = [...local]
  // A few receipts need only a bounded number of scans, even for a large local history.
  if (receipts.length <= 4) {
    for (const commit of receipts) {
      const index = commits.findIndex(entry => entry.sha === commit.sha)
      if (index < 0) commits.push(commit)
      else commits[index] = commit
    }
    return commits
  }
  const positions = new Map<string, number>()
  for (let i = 0; i < local.length; i++) {
    const sha = local[i]!.sha
    if (!positions.has(sha)) positions.set(sha, i)
  }
  for (const commit of receipts) {
    const index = positions.get(commit.sha)
    if (index === undefined) {
      positions.set(commit.sha, commits.length)
      commits.push(commit)
    } else {
      commits[index] = commit
    }
  }
  return commits
}
