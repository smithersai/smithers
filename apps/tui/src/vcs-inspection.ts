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

/** A confirmed CLI exit: a safe integer from 0 to 255. */
export const confirmed = (exit: unknown): exit is number =>
  typeof exit === "number" && Number.isSafeInteger(exit) && exit >= 0 && exit <= 255

/** A permitted, settled call with a confirmed exit: the only kind whose exit may be shown. */
export const exited = (call: Attempt): call is Attempt & { readonly exit: number } =>
  !call.denied && call.status !== "stopped" && call.status !== "running" && confirmed(call.exit)

/** A call that exited, unless it was a successful plain VCS inspection. */
export const checksWork = (call: Attempt): boolean => exited(call) && !inspects(call.subject, call.exit)
