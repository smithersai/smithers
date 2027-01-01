/**
 * Attaching a line: the history window to fold (the last 100 first-parent commits by default) and the fresh
 * Layer 1 and Layer 2 records of the line. Attaching commits nothing to the repository: every record lives in
 * Smithers' own state.
 *
 * @since 1.0.0
 */

import { initialState, type State } from "../chain/Model.ts"
import type { Issuer } from "../chain/ModelState.ts"
import { type AuditClock, startClock } from "./AuditClock.ts"
import { type BudgetLedger, emptyLedger } from "./Budget.ts"
import { initialSettings, type SettingsRecord } from "./Preferences.ts"
import { emptyUltraLedger, type ModeState, type UltraLedger } from "./Schedule.ts"
import { localSettlement, type SettlementState } from "./Settlement.ts"

/**
 * How many recent commits attach folds by default.
 *
 * @category constants
 * @since 1.0.0
 */
export const DEFAULT_HISTORY = 100

/**
 * The commits to fold, oldest first: the last `history` of a first-parent history given oldest first, or all.
 *
 * @category attach
 * @since 1.0.0
 * @throws {never}
 */
export const historyWindow = <A>(firstParent: ReadonlyArray<A>, history: "all" | number = DEFAULT_HISTORY): {
  readonly commits: ReadonlyArray<A>
  readonly boundary: A | null
} => {
  const commits = history === "all" ? firstParent : firstParent.slice(Math.max(0, firstParent.length - history))
  const cut = firstParent.length - commits.length
  return { commits, boundary: cut > 0 ? firstParent[cut - 1]! : null }
}

/**
 * Every record of an attached line, Layer 1 and Layer 2.
 *
 * @category models
 * @since 1.0.0
 */
export interface FactoryLine {
  readonly state: State
  readonly settings: SettingsRecord
  readonly audit: AuditClock
  readonly budget: BudgetLedger
  readonly ultra: UltraLedger
  readonly mode: ModeState
  readonly settlement: SettlementState
  readonly attachedAt: number
}

/**
 * The records of a newly attached line.
 *
 * @category attach
 * @since 1.0.0
 * @throws {never}
 */
export const attachLine = (init: {
  readonly tenant: string
  readonly repo: string
  readonly line: string
  readonly issuers: ReadonlyArray<Issuer>
  readonly attachedAt: number
}): FactoryLine => {
  const settings = initialSettings()
  return {
    state: initialState({ tenant: init.tenant, repo: init.repo, line: init.line, issuers: init.issuers }),
    settings,
    audit: startClock(`${init.repo}/${init.line}`, settings.coldHours, init.attachedAt),
    budget: emptyLedger(),
    ultra: emptyUltraLedger(),
    mode: { active: false, since: null },
    settlement: localSettlement(),
    attachedAt: init.attachedAt
  }
}
