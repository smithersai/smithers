/** The agent sees which revisions are waiting for a person. No release operation is exposed. */
type Snapshot = {
  base: string
  edition: string
  runs: ReadonlyArray<{ edition: string; request: string; state: string; ci?: unknown }>
  artifacts: ReadonlyArray<{ id: string; rev: number; state: string; digest?: string }>
}

export function proposalStatus({ base, edition, runs, artifacts }: Snapshot) {
  const run = runs[0]?.edition === edition ? runs[0] : undefined
  const verified = Boolean(
    run?.state === "Passed" &&
    run.ci &&
    artifacts.length &&
    artifacts.every(({ state }) => state === "Review" || state === "Accepted")
  )
  const pending = artifacts.filter(({ state }) => state !== "Accepted").map(({ id }) => id)
  return {
    base,
    edition,
    request: run?.request ?? null,
    verified,
    accepted: verified && !pending.length,
    pending,
    revisions: artifacts.map(({ id, rev, state, digest }) => ({ id, rev, state, digest: digest ?? null }))
  }
}
