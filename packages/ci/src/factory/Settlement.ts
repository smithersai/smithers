/**
 * Protected GitHub settlement (P23, P24).
 *
 * Immediately before a conditional fast-forward, settlement revalidates the exact proof, its epoch, ancestry from
 * the observed external base, audit currency, required reviews and access. It holds when the provider would mint a
 * merge or squash SHA no proof covers, while a repair runs, while an audit is due, and while settled history is
 * contested. A lost acknowledgement is resolved by an authoritative ref read, never by a blind second write. When
 * a settled SHA's proof is revoked, settlement freezes, shows the actual disputed SHA, and resumes only with a
 * verified forward-repair commit on top of it. Nothing here ever force-pushes.
 *
 * @since 1.0.0
 */

/**
 * The settlement state the wire shows.
 *
 * @category models
 * @since 1.0.0
 */
export interface SettlementState {
  readonly state: "local" | "observing" | "waiting" | "sending" | "settled" | "paused" | "unknown" | "contested"
  readonly actual: string | null
  readonly target: string | null
  readonly reason: string | null
  /** The settled SHA whose proof was revoked, while contested. */
  readonly disputed: string | null
}

/**
 * A line with no provider connected.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const localSettlement = (): SettlementState => ({
  state: "local",
  actual: null,
  target: null,
  reason: null,
  disputed: null
})

/**
 * What settlement checks before a write.
 *
 * @category models
 * @since 1.0.0
 */
export interface SettleInput {
  readonly preference: "safe" | "paused"
  readonly connected: boolean
  readonly accessOk: boolean
  /** The external ref as just read. */
  readonly actual: string | null
  /** The verified safe head to settle. */
  readonly proof:
    | { readonly id: string; readonly oid: string; readonly epoch: number; readonly revoked: boolean }
    | null
  readonly epoch: number
  /** Whether `proof.oid` descends from `actual`, so the update is a fast-forward. */
  readonly descends: boolean
  readonly auditCurrent: boolean
  readonly reviewsSatisfied: boolean
  /** Whether the provider would write a SHA other than `proof.oid` (merge or squash). */
  readonly mintsNewSha: boolean
  readonly recovering: boolean
  readonly disputed: string | null
}

/**
 * What to do now.
 *
 * @category models
 * @since 1.0.0
 */
export type SettleAction =
  | { readonly kind: "fast_forward"; readonly from: string | null; readonly to: string }
  | { readonly kind: "none"; readonly state: SettlementState["state"]; readonly reason: string }

/**
 * Decide whether to settle. Checks run from the strongest hold to the weakest, so the reason shown is the one that
 * matters most.
 *
 * @category settlement
 * @since 1.0.0
 * @throws {never}
 */
export const decide = (input: SettleInput): SettleAction => {
  const hold = (state: SettlementState["state"], reason: string): SettleAction => ({ kind: "none", state, reason })
  if (!input.connected) return hold("local", "Local only (no GitHub writes)")
  if (input.disputed !== null) return hold("contested", `Disputed ${input.disputed} · waiting for a verified repair`)
  if (input.preference === "paused") return hold("paused", "Paused by preference")
  if (!input.accessOk) return hold("paused", "Access revoked")
  if (input.recovering) return hold("waiting", "Repair in progress")
  const proof = input.proof
  if (proof === null) return hold("waiting", "No verified safe head")
  if (proof.revoked || proof.epoch !== input.epoch) return hold("waiting", "Proof no longer current")
  if (proof.oid === input.actual) return hold("settled", "Up to date")
  if (!input.auditCurrent) return hold("waiting", "Cold audit due")
  if (!input.reviewsSatisfied) return hold("waiting", "Required reviews missing")
  if (input.mintsNewSha) return hold("waiting", "GitHub would create an unverified SHA")
  if (!input.descends) return hold("waiting", "External base changed · replanning")
  return { kind: "fast_forward", from: input.actual, to: proof.oid }
}

/**
 * Resolve a write whose acknowledgement was lost, from an authoritative read of the ref: `settled` when it holds
 * the target, `retry` when it still holds the base, and `conflict` when someone else moved it.
 *
 * @category settlement
 * @since 1.0.0
 * @throws {never}
 */
export const reconcileLostAck = (
  write: { readonly from: string | null; readonly to: string },
  observed: string | null
):
  | "settled"
  | "retry"
  | "conflict" => (observed === write.to ? "settled" : observed === write.from ? "retry" : "conflict")

/**
 * Apply a revocation to settlement: if GitHub's actual SHA is among the revoked revisions, settlement is contested
 * on that SHA until a forward repair lands.
 *
 * @category settlement
 * @since 1.0.0
 * @throws {never}
 */
export const revokeSettled = (state: SettlementState, revoked: ReadonlyArray<string>): SettlementState =>
  state.actual !== null && revoked.includes(state.actual)
    ? {
      ...state,
      state: "contested",
      disputed: state.actual,
      target: null,
      reason: `Disputed ${state.actual} · proof revoked`
    }
    : state

/**
 * Whether a candidate ends the dispute: a verified commit whose parents include the disputed SHA, so GitHub moves
 * forward on top of it.
 *
 * @category settlement
 * @since 1.0.0
 * @throws {never}
 */
export const forwardRepairs = (
  state: SettlementState,
  candidate: { readonly parents: ReadonlyArray<string>; readonly verified: boolean }
): boolean => state.disputed !== null && candidate.verified && candidate.parents.includes(state.disputed)

/**
 * Record a confirmed settlement of `oid`, clearing any dispute the forward repair resolved.
 *
 * @category settlement
 * @since 1.0.0
 * @throws {never}
 */
export const settled = (oid: string): SettlementState => ({
  state: "settled",
  actual: oid,
  target: null,
  reason: null,
  disputed: null
})
