/** Metadata-only proof: native flush generation must match a fresh scoped Hub read.
 * The caller snapshots the guest filesystem after this proof to retain its WAL. */
export const verifiedSfsGeneration = (
  native: readonly unknown[],
  remote: unknown,
  sandboxId: string,
  repoId: string,
): number | undefined => {
  if (native.length !== 3) return undefined
  const [status, flushed, mount] = native as Array<Record<string, unknown> | null>
  if (!status || !flushed || !mount || status.sandboxId !== sandboxId || status.hydratedOk !== true ||
    !Number.isSafeInteger(flushed.generation) || Number(flushed.generation) < 1 ||
    mount.repoId !== repoId || typeof mount.baseCommitId !== "string" || mount.baseCommitId.length === 0) return undefined
  if (!remote || typeof remote !== "object") return undefined
  const hub = remote as Record<string, unknown>
  if (hub.sandboxId !== sandboxId || hub.generation !== flushed.generation || !Array.isArray(hub.mounts) || hub.mounts.length !== 1) return undefined
  const pinned = hub.mounts[0] as Record<string, unknown> | null
  return pinned && pinned.repoId === repoId && pinned.baseCommitId === mount.baseCommitId ? Number(flushed.generation) : undefined
}
