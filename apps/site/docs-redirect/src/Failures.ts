import * as Data from "effect/Data"

/*
 * The typed failure this Worker's one outbound seam speaks. It names the seam
 * and carries the native cause, so the handler can answer for it without
 * inspecting `Error` prototypes.
 *
 * Interruption is never one of these: a fiber interrupted because the client
 * went away stays an interruption and is settled at the Web boundary
 * (src/Boundary.ts), never restated as a 500.
 */

/** The connection to an upstream failed outright (DNS, TLS, reset, abort). */
export class UpstreamUnreachable extends Data.TaggedError("UpstreamUnreachable")<{
  readonly seam: string
  readonly cause: unknown
}> {
  override get message(): string {
    return this.cause instanceof Error ? this.cause.message : `${this.seam} is unreachable.`
  }
}
