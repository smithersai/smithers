import type { Changeset, Sandbox } from "../protocol/Schemas.ts"

const STORAGE_KEY = "smithers.sh.local.v1"

export interface LocalClientSnapshot {
  readonly sandboxes: ReadonlyArray<Sandbox>
  readonly changesets: ReadonlyArray<Changeset>
  readonly lastSandboxId: string | null
  readonly sidebarOpen: boolean
  readonly updatedAt: number
}

const emptySnapshot = (): LocalClientSnapshot => ({
  sandboxes: [],
  changesets: [],
  lastSandboxId: null,
  sidebarOpen: true,
  updatedAt: 0,
})

/**
 * Local-first client cache:
 * - Browser persists to `localStorage` so reloads paint immediately before sync completes.
 * - Non-browser (CLI / bare-metal / tests) degrades cleanly to an in-memory map.
 */
export const loadLocalSnapshot = (): LocalClientSnapshot => {
  try {
    if (typeof localStorage === "undefined") return emptySnapshot()
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptySnapshot()
    const parsed = JSON.parse(raw) as Partial<LocalClientSnapshot>
    return {
      sandboxes: Array.isArray(parsed.sandboxes) ? parsed.sandboxes : [],
      changesets: Array.isArray(parsed.changesets) ? parsed.changesets : [],
      lastSandboxId: typeof parsed.lastSandboxId === "string" ? parsed.lastSandboxId : null,
      sidebarOpen: typeof parsed.sidebarOpen === "boolean" ? parsed.sidebarOpen : true,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    }
  } catch {
    return emptySnapshot()
  }
}

export const saveLocalSnapshot = (snapshot: LocalClientSnapshot): void => {
  try {
    if (typeof localStorage === "undefined") return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // Ignore storage quota errors
  }
}
