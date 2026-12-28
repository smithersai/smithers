import type { DriverLease, DriverPrincipal } from "../src/protocol/Schemas.ts"

export const emptyLease = (): DriverLease => ({
  driver: null,
  viewers: [],
  acquiredAt: null,
})

const samePrincipal = (a: Pick<DriverPrincipal, "id" | "type">, b: Pick<DriverPrincipal, "id" | "type">): boolean =>
  a.id === b.id && a.type === b.type

const withoutPrincipal = (
  list: ReadonlyArray<DriverPrincipal>,
  principal: DriverPrincipal,
): Array<DriverPrincipal> => list.filter((p) => !samePrincipal(p, principal))

/**
 * Single-driver multiplayer lease:
 * - At most one principal drives (writes/resizes) at any time.
 * - Everyone else attaches as a read-only viewer.
 * - Supports both `human` and `agent` principals so agents can drive seamlessly later.
 */
export const joinLease = (
  lease: DriverLease,
  principal: DriverPrincipal,
  canDrive: boolean,
  now: number,
): DriverLease => {
  if (lease.driver && samePrincipal(lease.driver, principal)) {
    return {
      ...lease,
      viewers: withoutPrincipal(lease.viewers, principal),
    }
  }
  if (lease.driver === null && canDrive) {
    return {
      driver: principal,
      viewers: withoutPrincipal(lease.viewers, principal),
      acquiredAt: now,
    }
  }
  return {
    ...lease,
    viewers: [...withoutPrincipal(lease.viewers, principal), principal],
  }
}

export const claimDriver = (
  lease: DriverLease,
  principal: DriverPrincipal,
  canDrive: boolean,
  now: number,
  options?: { readonly force?: boolean },
): { readonly lease: DriverLease; readonly granted: boolean } => {
  if (!canDrive) return { lease, granted: false }
  if (lease.driver && samePrincipal(lease.driver, principal)) {
    return { lease, granted: true }
  }
  if (lease.driver !== null && !options?.force) {
    return { lease, granted: false }
  }
  const prior = lease.driver
  const nextViewers = withoutPrincipal(lease.viewers, principal)
  if (prior) nextViewers.push(prior)
  return {
    granted: true,
    lease: {
      driver: principal,
      viewers: nextViewers,
      acquiredAt: now,
    },
  }
}

export const releaseDriver = (
  lease: DriverLease,
  principal: DriverPrincipal,
): DriverLease => {
  if (!lease.driver || !samePrincipal(lease.driver, principal)) return lease
  return {
    driver: null,
    viewers: [...withoutPrincipal(lease.viewers, principal), principal],
    acquiredAt: null,
  }
}

export const leaveLease = (
  lease: DriverLease,
  principal: DriverPrincipal,
): DriverLease => {
  const isDriver = lease.driver !== null && samePrincipal(lease.driver, principal)
  return {
    driver: isDriver ? null : lease.driver,
    viewers: withoutPrincipal(lease.viewers, principal),
    acquiredAt: isDriver ? null : lease.acquiredAt,
  }
}

export const isDriver = (lease: DriverLease, principal: Pick<DriverPrincipal, "id" | "type">): boolean =>
  lease.driver !== null && samePrincipal(lease.driver, principal)
