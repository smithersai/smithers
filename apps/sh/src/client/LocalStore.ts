const PREFERENCES_KEY = "smithers.sh.preferences.v1"
const LEGACY_KEY = "smithers.sh.local.v1"

export interface LocalClientPreferences {
  readonly sidebarOpen: boolean
}

/** Preserve sidebar preference while retiring cached workspace and terminal metadata. */
export const loadLocalPreferences = (): LocalClientPreferences => {
  let sidebarOpen = true
  try {
    if (typeof localStorage === "undefined") return { sidebarOpen }
    const raw = localStorage.getItem(PREFERENCES_KEY) ?? localStorage.getItem(LEGACY_KEY)
    if (raw) {
      try {
        const value: unknown = JSON.parse(raw)
        if (value !== null && typeof value === "object" && "sidebarOpen" in value &&
            typeof value.sidebarOpen === "boolean") sidebarOpen = value.sidebarOpen
      } catch {
        // Malformed legacy data is discarded too.
      }
    }
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ sidebarOpen }))
    localStorage.removeItem(LEGACY_KEY)
  } catch {
    // Storage may be unavailable; the preference remains usable for this page.
  }
  return { sidebarOpen }
}

export const saveLocalPreferences = (preferences: LocalClientPreferences): void => {
  try {
    if (typeof localStorage === "undefined") return
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ sidebarOpen: preferences.sidebarOpen }))
    localStorage.removeItem(LEGACY_KEY)
  } catch {
    // Storage may be unavailable or full.
  }
}

export interface PendingChangesetRequest { readonly userId: string; readonly requestId: string; readonly sandboxId: string; readonly title: string }
const requestKey = (userId: string, sandboxId: string, title: string) =>
  `smithers.sh.changeset-request.v1:${encodeURIComponent(userId)}:${encodeURIComponent(sandboxId)}:${encodeURIComponent(title)}`

/** Pending input identity only; workspace/terminal snapshots are never stored here. */
export const pendingChangesetRequest = (
  userId: string, sandboxId: string, title: string, previous: PendingChangesetRequest | null,
): PendingChangesetRequest => {
  if (previous?.userId === userId && previous.sandboxId === sandboxId && previous.title === title) return previous
  try {
    const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(requestKey(userId, sandboxId, title))
    const stored: unknown = raw ? JSON.parse(raw) : null
    if (stored && typeof stored === "object" && "requestId" in stored && typeof stored.requestId === "string" && /^[a-f0-9-]{36}$/.test(stored.requestId)) {
      return { userId, requestId: stored.requestId, sandboxId, title }
    }
  } catch { /* Storage may be unavailable; current input identity still lives in the model. */ }
  const value = { userId, requestId: crypto.randomUUID(), sandboxId, title }
  try { if (typeof sessionStorage !== "undefined") sessionStorage.setItem(requestKey(userId, sandboxId, title), JSON.stringify(value)) } catch {}
  return value
}

export const settleChangesetRequest = (userId: string, sandboxId: string, title: string): void => {
  try { if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(requestKey(userId, sandboxId, title)) } catch {}
}
