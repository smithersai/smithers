/**
 * How the factory CLI shows each reply to a person: the three heads first, counts that never merge passed fresh,
 * reused, failed and incomplete, and the first 8 hex characters of a revision.
 *
 * @since 1.0.0
 */

import type {
  CacheSignal,
  CacheSilence,
  Counts,
  Event,
  Item,
  Operation,
  Page,
  Repair,
  Revision,
  Settings,
  Status
} from "../api/Wire.ts"
import { bpsToPercent } from "../factory/Preferences.ts"

/**
 * A revision's short name.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const short = (
  oid: string | null | undefined
): string => (oid === null || oid === undefined ? "none" : oid.slice(0, 8))

/**
 * Honest counts: passed fresh, reused, failed and incomplete, each on its own.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const countsText = (counts: Counts): string =>
  `${counts.passedFresh} passed fresh · ${counts.reused} reused · ${counts.failed} failed · ${counts.incomplete} incomplete`

/**
 * The status panel.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const statusText = (status: Status): string => {
  const safe = status.safeHead
  const lines = [
    `${status.repo} · ${status.line} · rev ${status.rev} · epoch ${status.epoch} · ${status.phase}`,
    `  Unsafe head   ${short(status.unsafeHead)}  ${
      status.unsafeHead === null ? "nothing integrated yet" : "speculative · integrated"
    }`,
    `  Safe head     ${
      safe === null
        ? "none      not verified yet"
        : `${short(safe.oid)}  verified · ${countsText(safe.counts)}${safe.cold ? " · cold" : ""}`
    }`,
    `  GitHub        ${
      status.github.state === "local"
        ? "local only (no GitHub writes)"
        : `${short(status.github.actual)}  ${status.github.state}`
    }`,
    `  HEAD lock     ${
      status.lock === null ? "unlocked" : `locked · repair ${status.lock.repair} · ${status.lock.held} held`
    }`,
    `  Sync          ${status.sync.done}${status.sync.total === null ? "" : `/${status.sync.total}`} commits`,
    `  Pace          confidence=${
      bpsToPercent(status.pace.confidenceBps)
    } (support ${status.pace.support}/${status.pace.supportRequired}) · ultra-fast=${status.pace.state}`,
    `  Cache health  ${
      status.cacheHealth.bazelHitRateBps === null
        ? "no Bazel lookups yet"
        : `${(status.cacheHealth.bazelHitRateBps / 100).toFixed(1)}% Bazel hit`
    } · ${status.cacheHealth.catastrophic24h} catastrophic (24h) · ${status.cacheHealth.agentFixes24h} agent fixes · ${status.cacheHealth.activeSilences} benign silenced`
  ]
  for (const blocker of status.blockers) lines.push(`  Blocked       ${blocker.message} ${blocker.remedy}`)
  return lines.join("\n")
}

/**
 * One revision: its decision, counts and checks.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const revisionText = (revision: Revision): string => {
  const lines = [
    `${short(revision.oid)} · epoch ${revision.epoch} · ${revision.verification} · ${countsText(revision.counts)}`,
    `  Decision  ${revision.originalDecision.kind} · ${revision.originalDecision.why}`,
    ...revision.checks.items.map((check) =>
      `  ${check.status.padEnd(12)} ${check.job} · ${check.unit} · ${check.reason}`
    ),
    ...revision.blockers.map((blocker) => `  Blocked  ${blocker.message} ${blocker.remedy}`),
    `  Reproduce  ${revision.reproduceCmd}`
  ]
  return lines.join("\n")
}

/**
 * An operation: what was asked and where it stands.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const operationText = (verb: string, operation: Operation): string => {
  const parts = [`${verb} (${operation.id} · ${operation.state})`]
  if (operation.oid !== null) parts.push(short(operation.oid))
  if (operation.proof !== null) parts.push(`verified · ${countsText(operation.proof.counts)}`)
  if (operation.issue !== null) parts.push(`${operation.issue.message} ${operation.issue.remedy}`)
  return parts.join(" · ")
}

/**
 * The saved preferences.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const settingsText = (settings: Settings): string =>
  [
    `Confidence      ${bpsToPercent(settings.confidenceBps)}`,
    `Budget          ${settings.budgetMinutes === null ? "none" : `${settings.budgetMinutes} runner-min/day`}`,
    `Throughput      ${settings.throughput}`,
    `Ultra-Fast Mode ${settings.ultra}`,
    `Cold audits     every ${settings.coldHours}h`,
    `Settlement      ${settings.settlement}`,
    `Context         ${settings.context ? "on" : "off"}`,
    `Hint            ${settings.hasHint ? "saved (private)" : "none"}`,
    `Revision        ${settings.rev}`
  ].join("\n")

/**
 * The queue.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const queueText = (page: Page<Item>): string =>
  page.items.length === 0
    ? "The queue is empty."
    : page.items.map((item) =>
      `  #${item.pr}  ${short(item.source)} (${item.commits.length} commit${item.commits.length === 1 ? "" : "s"})  ${
        item.decision?.kind === "unrun_ultra" ? "UNRUN · Ultra-Fast Mode" : item.state
      }`
    ).join("\n")

/**
 * Recent repairs, or one.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const repairText = (repair: Repair): string =>
  `  ${repair.id}  ${repair.trigger} · ${repair.phase} · ${short(repair.oldTip)} → ${
    short(repair.newTip)
  } · ${repair.reason}`

/**
 * Cache signals.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const signalText = (signal: CacheSignal): string =>
  `  ${signal.id}  [${signal.source}]  ${signal.severity} · ${signal.kind} · ${signal.target} · ${short(signal.oid)}`

/**
 * Model-driven silences.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const silenceText = (silence: CacheSilence): string =>
  [
    `  ${silence.id}  [${silence.source}]  ${silence.targetPattern}  ${silence.status} (${silence.suppressedInvestigations} suppressed)`,
    `           rationale: "${silence.rationale}"`,
    `           override:  smithers-ci cache unsilence ${silence.id} --reason "..."`
  ].join("\n")

/**
 * One event.
 *
 * @category text
 * @since 1.0.0
 * @throws {never}
 */
export const eventText = (event: Event): string => `${event.seq}  ${event.at}  ${event.type}`
