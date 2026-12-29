/**
 * Grant the request that was asked for and nothing more, then prove an
 * envelope covers it before storing it.
 *
 * @since 1.0.0
 */
import { Capability } from "@smthrs/capability"
import { Option } from "effect"

/**
 * Derives the exact grant for a request, or nothing when the grammar cannot
 * express the resource without widening it.
 *
 * @param request - The capability a person approved.
 * @returns The grant pattern, or `Option.none()` when no matching exact pattern can be derived.
 * @since 1.0.0
 */
export const exactGrant = (request: Capability.Capability): Option.Option<Capability.CapabilityPattern> =>
  Capability.patternFromCapability(request)

/**
 * Builds a subtree grant from an untrusted directory. The directory becomes an
 * exact capability first, so a `*` in it refuses instead of widening the grant.
 * An empty path and `/` refuse because their subtree is the whole filesystem,
 * and `.` refuses because no pattern selects only the working directory.
 *
 * @param directory - An agent-supplied directory path.
 * @returns `fs:write` on `<directory>/**`, or `Option.none()`.
 * @since 1.0.0
 */
export const subtreeGrant = (directory: string): Option.Option<Capability.CapabilityPattern> => {
  const root = directory.replace(/\/+$/, "")
  if (root === "" || root === ".") return Option.none()
  return Option.map(
    exactGrant(Capability.make("fs:write", root)),
    (exact) => new Capability.CapabilityPattern({ action: exact.action, resource: `${exact.resource}/**` })
  )
}

/**
 * Reports whether an envelope provably covers a claim. A `false` means the
 * coverage is not provable, so the caller asks again rather than storing it.
 *
 * @param envelope - The pattern a run already holds.
 * @param claim - The pattern a call needs.
 * @returns Whether every capability `claim` selects is selected by `envelope`.
 * @since 1.0.0
 */
export const covers = (envelope: Capability.CapabilityPattern, claim: Capability.CapabilityPattern): boolean =>
  Capability.subsumes(envelope, claim)
