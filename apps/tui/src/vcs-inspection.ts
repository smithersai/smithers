/** Whether a shell command checked the work: one leaf predicate for worker cards and change records. */

const showsState =
  /^(?:git|jj)[ \t]+(?:status|st|diff|log|show|blame)\b(?!.*[ \t]--(?:check|exit-code|no-index|quiet)\b)(?:[ \t]+[A-Za-z0-9_./:@%+=,-]+)*[ \t]*$/
/**
 * Omit only successful plain VCS inspections, optionally separated by known command boundaries;
 * a single trailing `;` just ends the last one.
 * The whole segment must match: pipes, redirections, quotes, expansions and other uncertain syntax
 * stay receipts. In particular, operators inside quoted arguments cannot turn into command boundaries.
 */
const inspects = (command: string, exit: number): boolean =>
  exit === 0 &&
  command.trim().replace(/;$/, "").split(/[ \t]*(?:&&|\|\||;|\n)[ \t]*/).every((segment) => showsState.test(segment))

/** The recorded fields that decide whether a call checked the work. */
export interface Attempt {
  readonly subject: string
  readonly exit?: number | undefined
  readonly denied?: boolean | undefined
  /** A stopped or running call has no confirmed exit, whatever it reported. */
  readonly status?: string | undefined
}

/** A permitted, settled call with a confirmed exit, unless it was a successful plain VCS inspection. */
export const checksWork = (call: Attempt): boolean =>
  !call.denied && call.status !== "stopped" && call.status !== "running" && call.exit !== undefined &&
  !inspects(call.subject, call.exit)
