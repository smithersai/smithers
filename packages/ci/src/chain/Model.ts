/**
 * Every strict Layer 1 record and the initial line state.
 *
 * @since 1.0.0
 */

import { initialClassifier } from "./Classifier.ts"
import { canonicalDigest } from "./Math.ts"
import type { LineSigning } from "./ModelProof.ts"
import type { Issuer, State } from "./ModelState.ts"
import { lineageOf } from "./ModelState.ts"

export * from "./ModelCache.ts"
export * from "./ModelCore.ts"
export * from "./ModelEvents.ts"
export * from "./ModelProof.ts"
export * from "./ModelState.ts"

/**
 * What a new line needs: its identity, trusted issuers, and the trust partition, rules and toolset digests. With
 * `signing`, the line promotes only proofs whose signatures its keyring verifies, its first proof included.
 *
 * @category state
 * @since 1.0.0
 */
export interface LineInit {
  readonly tenant: string
  readonly repo: string
  readonly line: string
  readonly issuers: ReadonlyArray<Issuer>
  readonly trust?: string
  readonly rules?: string
  readonly toolset?: string
  readonly signing?: LineSigning
}

/**
 * The state of a line that has accepted nothing.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const initialState = (init: LineInit): State => {
  const lineage = lineageOf(init.tenant, init.repo, init.line)
  return {
    v: 1,
    tenant: init.tenant,
    repo: init.repo,
    line: init.line,
    lineage,
    trust: init.trust ?? canonicalDigest(["trust", "default"]),
    epoch: 0,
    seq: 0,
    generation: 0,
    order: null,
    cursor: null,
    boundary: null,
    chain: canonicalDigest(["chain", lineage]),
    spine: [],
    unsafeHead: null,
    safeHead: null,
    anchors: [],
    disputed: null,
    headLock: null,
    lastFence: 0,
    graph: null,
    toolset: init.toolset ?? canonicalDigest(["toolset", "coarse"]),
    rules: init.rules ?? canonicalDigest(["rules", "v1"]),
    obligations: [],
    assumptions: [],
    issuers: [...init.issuers],
    classifier: initialClassifier(),
    enrichment: { userHints: [], externalContext: [] },
    verifying: null,
    proofs: [],
    revoked: [],
    taint: [],
    openTraps: [],
    cache: {
      ledger: [],
      silences: [],
      cases: [],
      recurrences: [],
      quarantined: [],
      fixes: [],
      suppressedInvestigations: 0,
      passive: 0,
      catastrophic: 0
    },
    incident: null,
    closed: [],
    held: [],
    replaced: [],
    ...(init.signing === undefined ? {} : { signing: init.signing })
  }
}
