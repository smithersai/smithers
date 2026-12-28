/** The bootstrap Node lease shared with Effect repository flows. */
export const defaultLockTimeoutMs: number
/** The lease a land needs to finish `validationMs` of checks and then publish. */
export function landHoldMs(validationMs: number): number
/** Why another caller may revoke the ticket in `directory` at `now`, or undefined. */
export function expiry(directory: string, now: number, staleMs: number, maxHoldMs: number): string | undefined
export interface LockOptions {
  timeoutMs?: number
  maxHoldMs?: number
  staleMs?: number
  heartbeatMs?: number
  signal?: AbortSignal
  now?: () => number
  wait?: (ms: number) => Promise<void>
  heartbeat?: boolean
  heartbeatProgram?: string
  onEvent?: (event: { stage: string }) => void
  log?: (line: string) => void
}
export interface LandLease {
  (): Promise<void>
  ticket: string
  check(): void
  push(command: string, args: ReadonlyArray<string>, options?: {
    cwd?: string
    env?: Record<string, string | undefined>
    stream?: boolean
  }): Promise<{ status: number | null; signal?: string | null }>
}
export function acquireLock(path: string, options?: LockOptions): Promise<LandLease>
