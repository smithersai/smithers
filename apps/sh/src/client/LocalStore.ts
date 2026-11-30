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
