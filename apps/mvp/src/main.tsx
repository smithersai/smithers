import { applyDocumentLocale } from "./documentLocale"
import { PendingSnapshot } from "@smthrs/platform-browser"
import { hostRecords, thrownName } from "./hostRecords"
import { applyRelease, hasNewerLiveBuild, preloadKind, preloadWindow, type ReleaseReason, type UpdateActivationSource, watchControllerUpdates, watchInstalls, watchUpdates } from "./pwa"
import { reloadedBecause, reloadFor } from "./reloadReason"
import { Button, EmptyState, SmithersUiStyles } from "@smthrs/ui"
import { BrowserCollectionCoordinator, createBrowserWASQLitePersistence } from "@tanstack/browser-db-sqlite-persistence"
import { SharedSqlite, StoragePersistence, WebLock } from "@smthrs/platform-browser"
import { IndexedDBAdapter, startOfflineExecutor, WebOnlineDetector } from "@tanstack/offline-transactions"
import { RouterProvider } from "@tanstack/react-router"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { registerSW } from "virtual:pwa-register"
import { AppProviders } from "./AppProviders"
import { type BootOptions, type Host, realServices, start } from "./boot"
import { ProjectFormProvider } from "./features/projects/components/ProjectsHome"
import { THEME_ATTRIBUTE, THEME_MIRROR_KEY } from "./features/theme/contract"
import { ENGINE_NAME, OUTBOX_DATABASE } from "./flows/contract"
import { router } from "./router"
import { navigateTo } from "./features/navigation/router"
import { AppErrorBoundary } from "./screens/root/AppErrorBoundary"
import { activationGate, type Adoption, boundFetch, outboxPrincipal, DeviceIdentityRefused, IDENTITY_MESSAGE, readReceipt, type Receipt, reopenDue, VISITOR } from "./device/identity.vibe"
import { DEVICE_ADOPTED_EVENT, NO_DEVICE_DATA, type SessionState } from "./features/auth/contract"
import { failedWorker, memoryStorage, pageWipe, SIGN_OUT_LOCK, unwiped } from "./wipe"
import { claimEditorTabId } from "./device/editorTab"
import { olderLeader, watchLeader } from "./device/olderLeader"
import { deviceRegistry } from "./device/registry"
import { awaitEditorWrites, hasFailedEditorWrite, hasPendingEditorWrites } from "./features/flows-ui/editorWrites.vibe"
import "./styles/fonts.css"
import { markStage } from "./bootStages.vibe"
import { followingOutbox } from "./outboxFollower"
import { readDenials as shardReadDenials } from "./features/chat/messagesShardClient"
import * as RefusalMarks from "./features/conversations/marks"
import { followRoute, takeShell, verifyingFetch } from "./firstPaint/page"
import { prefetchingFetch, takeRepoPrefetch } from "./firstPaint/repoPrefetch"

// The boot's first stage: the bundle has loaded and runs (src/bootStages.ts).
markStage(performance, "page")
// The first paint's shell, when index.html's inline script painted, or is about to paint, for this route
// (src/firstPaint/shell.ts): this page adopts its `smithers-data` hold and checks its viewer against every session answer.
const firstPaint = takeShell(window)
followRoute(firstPaint, router.history)
const repoPrefetch = takeRepoPrefetch(window)
if (repoPrefetch !== undefined) router.history.subscribe(() => repoPrefetch.revoke())

// The build this bundle is, which vite.config.ts names from the deployed revision (`version.json` beside the app);
// `dev` under the dev server and wherever the build named none.
declare const __SMITHERS_BUILD__: string | undefined
applyDocumentLocale(document.documentElement, navigator.language)
window.addEventListener("languagechange", () => applyDocumentLocale(document.documentElement, navigator.language))

const BUILD = typeof __SMITHERS_BUILD__ === "string" ? __SMITHERS_BUILD__ : "dev"

// The page: `start` runs the app's one program, and React renders the chat, sign-in, theme, repository and slash-command
// layers it hands over.
// This is the browser's host: everything platform-specific the app's layers take as arguments
// (docs/decisions/0002-local-first.md §6).
const inputStillUnsaved = () =>
  document.querySelector('[data-draft="unsaved"]') !== null ||
  Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).some((input) => input.value !== "")

/** Passwords stay only in their field; chat marks its composer unsaved until SQLite or the shared prompt confirms it. */
const awaitSafeInputs = (): Promise<void> => {
  if (!inputStillUnsaved()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      if (inputStillUnsaved()) return
      observer.disconnect()
      document.removeEventListener("input", done, true)
      document.removeEventListener("reset", afterReset, true)
      resolve()
    }
    const afterReset = () => queueMicrotask(done)
    const observer = new MutationObserver(done)
    observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true, attributeFilter: ["data-draft"] })
    document.addEventListener("input", done, true)
    document.addEventListener("reset", afterReset, true)
    done()
  })
}

// What this host sees go wrong, for the app's program to log once it starts (src/hostRecords.ts, src/boot.ts): the
// service worker's registration, install, update checks and held reloads, and React's render errors.
const records = hostRecords()
// Why this boot is a reload, if it is one; every reload below names its reason for the next boot (src/reloadReason.ts).
const reasonStorage = () => sessionStorage
const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined
const reloaded = reloadedBecause(reasonStorage, navigation?.type, Date.now())
if (reloaded !== undefined) records.record({ _tag: "page.reload", reason: reloaded })
const reloadWith = reloadFor({
  storage: reasonStorage,
  now: Date.now,
  log: (reason) => console.info("page.reload", { reason }),
  reload: () => window.location.reload(),
})
let updateReloading = false
let swStarted = false
let immediateVersionCheck = false
const delivery = preloadWindow(() => performance.now())
const loggedPreloads = new Set<string>()
let checkAfterPreload: (() => void) | undefined
let activePreload: (() => void) | undefined
// Installed before the deferred service worker registration. No request URL, exception or component props enter records.
window.addEventListener("vite:preloadError", (event) => {
  const network = navigator.onLine ? "online" : "offline"
  const kind = preloadKind((event as Event & { payload?: unknown }).payload)
  const key = network + kind
  if (!loggedPreloads.has(key)) {
    loggedPreloads.add(key)
    records.record({ _tag: "pwa.preload", kind, network, controlled: navigator.serviceWorker?.controller != null, activated: updateReloading })
  }
  delivery.failed(kind, network === "online", updateReloading ? undefined : checkAfterPreload)
  if (kind !== "other" && network === "online") {
    activePreload?.()
    if (!updateReloading && checkAfterPreload === undefined) {
      if ("serviceWorker" in navigator && navigator.serviceWorker.controller != null) {
        startServiceWorker()
      } else if (!immediateVersionCheck) {
        immediateVersionCheck = true
        void hasNewerLiveBuild(BUILD, window.fetch.bind(window)).then((newer) => {
          immediateVersionCheck = false
          if (newer) releaseActivated("version_mismatch")
        })
      }
    }
  }
})
const editorUpdateParked = () => {
  records.record({ _tag: "pwa.update", outcome: "editor_unpersisted" })
  window.alert("Couldn't save your edit on this device. Copy it before reloading.")
}
/** Reloads into a new release once every editor's write is saved and no input holds unsaved text. */
const reloadWhenSafe = async (reason: ReleaseReason) => {
  for (;;) {
    await awaitEditorWrites()
    if (hasFailedEditorWrite()) {
      editorUpdateParked()
      return
    }
    await awaitSafeInputs()
    if (hasFailedEditorWrite()) {
      editorUpdateParked()
      return
    }
    if (hasPendingEditorWrites() || inputStillUnsaved()) continue
    reloadWith(reason)
    return
  }
}

const releaseActivated = (via: UpdateActivationSource) => {
  if (updateReloading) return
  updateReloading = true
  records.record({ _tag: "pwa.update", outcome: "activated", via })
  applyRelease({
    hidden: () => document.visibilityState === "hidden",
    listen: (signal, listener) => {
      if (signal === "visibility") {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      }
      // The old page can't load the module: its import still fails, so the page's error shows (with Retry) until the
      // editors' gate lets the reload run.
      activePreload = listener
      return () => { activePreload = undefined }
    },
    reload: (reason) => void reloadWhenSafe(reason),
  }, delivery.recent() && navigator.onLine)
}
// Listen for controller replacements immediately so an update activating before deferred `registerSW()`, from a
// waiting worker that `workbox-window` does not attach `statechange` to, or after an earlier update is never missed.
if ("serviceWorker" in navigator) {
  watchControllerUpdates(navigator.serviceWorker, () => releaseActivated("controllerchange"))
}

// Defer service-worker registration until the initial page load settles so SW precaching never contends with
// critical-path JS, CSS or API traffic on a cold visit.
const startServiceWorker = () => {
  if (swStarted) return
  swStarted = true
  registerSW({
    immediate: true,
    onRegistered: (registration) => {
      if (!registration) return
      checkAfterPreload = () => {
        // recorded: pwa.update.check logs this failed worker check
        void registration.update().then(
          () => {
            if (updateReloading || registration.installing !== null || registration.waiting !== null || !navigator.onLine) return
            void hasNewerLiveBuild(BUILD, window.fetch.bind(window)).then((newer) => {
              if (newer) releaseActivated("version_mismatch")
            })
          },
          () => records.record({ _tag: "pwa.update.check", trigger: "preload" }),
        )
      }
      if (!updateReloading) delivery.check(checkAfterPreload)
      watchInstalls(registration, () => records.record({ _tag: "pwa.install" }))
      watchUpdates(registration, {
        visible: () => document.visibilityState === "visible",
        listen: (trigger, check) => {
          if (trigger === "navigation") return router.subscribe("onResolved", check)
          const target = trigger === "visible" ? document : window
          const event = trigger === "visible" ? "visibilitychange" : "focus"
          target.addEventListener(event, check)
          return () => target.removeEventListener(event, check)
        },
        // The console line is the release end-to-end test's (e2e/pwa-update.spec.ts); a failed check is the app's record.
        record: (trigger, outcome) => {
          console.info("pwa.update.check", { trigger, outcome })
          if (outcome === "failed") records.record({ _tag: "pwa.update.check", trigger })
        },
      })
    },
    // A new release activated: it waits until the page is hidden, or needs a module only the old release had (src/pwa.ts
    // `applyRelease`, decision 0131); then the editors' gate above holds the reload until every edit is saved.
    onNeedReload: () => releaseActivated("workbox"),
    onRegisterError: (error: unknown) => records.record({ _tag: "pwa.register", name: thrownName(error) }),
  })
}
const scheduleServiceWorker = () => {
  const idle = (window as { readonly requestIdleCallback?: (cb: () => void, opts?: { readonly timeout: number }) => number }).requestIdleCallback
  if (idle !== undefined) idle(startServiceWorker, { timeout: 2_000 })
  else window.setTimeout(startServiceWorker, 0)
}
if (document.readyState === "complete") scheduleServiceWorker()
else window.addEventListener("load", scheduleServiceWorker, { once: true })
// React reports every render error here: one a boundary caught (a page's, a plugin's, or the app's own, which shows
// instead of a blank page) and one nothing caught. Under the dev server the console keeps React's own report.
const root = createRoot(document.getElementById("root")!, {
  onCaughtError: (error, info) => {
    records.record({ _tag: "render", boundary: "caught", name: thrownName(error), clientBuild: BUILD, controlled: navigator.serviceWorker?.controller != null })
    if (import.meta.env.DEV) console.error(error, info.componentStack)
  },
  onUncaughtError: (error, info) => {
    records.record({ _tag: "render", boundary: "uncaught", name: thrownName(error), clientBuild: BUILD, controlled: navigator.serviceWorker?.controller != null })
    if (import.meta.env.DEV) console.error(error, info.componentStack)
  },
})

// Sign-out's wipe (src/wipe.ts, decision 0008 §4.6): this page hears wipes from the start and holds the device's data
// while it runs. A boot a sign-out marked deletes the engine's OPFS directory (the engine's store and the device store)
// and the outbox's IndexedDB database once no other page and no engine worker has them open. The theme's mirror stays.
let wipeFailureRoot: ReturnType<typeof createRoot> | undefined
const wipe = pageWipe(
  {
    locks: navigator.locks,
    record: (outcome) => records.record({ _tag: "device.lifecycle", outcome }),
    failed: () => {
      // Stopping unmounts the app. This retry stays available without reopening its runtime or stores.
      wipeFailureRoot ??= createRoot(document.getElementById("root")!)
      wipeFailureRoot.render(<StrictMode><SmithersUiStyles withTheme /><main role="alert"><EmptyState
        title="Wipe failed"
        action={<Button onClick={() => {
          // recorded: wipe records its own failure and keeps the retry screen shown
          void wipe.wipe().catch(() => undefined)
        }}>Retry</Button>}
      /></main></StrictMode>)
    },
    // Read when used: a browser that blocks storage throws on reaching `localStorage`.
    marks: {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
      removeItem: (key) => localStorage.removeItem(key),
      key: (index) => localStorage.key(index),
      get length() {
        return localStorage.length
      },
    },
    directory: () => navigator.storage.getDirectory(),
    indexedDB,
    channel: (name) => new BroadcastChannel(name),
    reload: reloadWith,
  },
  { engine: ENGINE_NAME, outbox: OUTBOX_DATABASE },
)

// Whose data the device holds (src/device/identity.ts, decision 0021 "Device ownership"). The leading engine worker
// checks before its engine starts and sends a receipt, checked against the browser's session now for a tab that
// follows it. This page opens the device store and the outbox only on a receipt that names an owner (`retained`);
// until one comes, both wait, as they wait for a leader anyway. Otherwise it runs on memory stores, and the device's
// data stays sealed and whole.
let deviceOwner: string | undefined
let deviceSessionTag: string | undefined
// Whether the owner held the device's data before this activation (`Receipt.continuous`): only then are the outbox's
// writes stored before writes named who queued them theirs.
let deviceContinuous = false
// Sealed only because no one was signed in, or ChatApi couldn't say who: the owner signing in reopens this page.
let sealedUntilSignIn = false
let engineWorker: Worker | undefined
const sealed = () => new DeviceIdentityRefused({ reason: "sealed" })
const activation = activationGate(() => {
  // This page's worker never serves it, nor leads with its view: its engine is unavailable, and says why.
  engineWorker?.terminate()
  engineWorker?.dispatchEvent(new ErrorEvent("error", { error: sealed() }))
})
void activation.ready.then(() => markStage(performance, "activation"))
// Reopening loads every page again so a new activation checks the session the browser has now. Once a minute at most
// from this tab: a second mismatch so soon settles on memory instead of reloading again. A tab of an older build leading
// the store reopens every page at most once in ten minutes from this tab: a leader that doesn't load again (a build
// older than the wipe channel) leaves this page on what it can read, never reloading it every minute. True when it
// reopened.
const REOPENED = "smithers-identity-reopened"
const OLDER_LEADER_REOPENED = "smithers-older-leader-reopened"
interface PendingReopen {
  readonly why: () => void
  readonly reason: "identity_reopen" | "older_leader"
  readonly mark: string
  readonly within: number
}
const pendingReopens = new Map<string, PendingReopen>()
const inFlightReopens = new Set<string>()
const lockWaiters = new Set<string>()
const reopenDeadlines = new Map<string, { cancelled: boolean }>()
let stopReopenListeners: (() => void) | undefined
const flushPendingReopens = () => {
  for (const entry of [...pendingReopens.values()]) {
    void reopen(entry.why, entry.reason, entry.mark, entry.within)
  }
}
const watchReopenSignals = () => {
  if (stopReopenListeners !== undefined) return
  const onVisible = () => { if (document.visibilityState === "visible") flushPendingReopens() }
  document.addEventListener("visibilitychange", onVisible)
  window.addEventListener("focus", flushPendingReopens)
  window.addEventListener("online", flushPendingReopens)
  const unsubRoute = router.subscribe("onResolved", flushPendingReopens)
  stopReopenListeners = () => {
    document.removeEventListener("visibilitychange", onVisible)
    window.removeEventListener("focus", flushPendingReopens)
    window.removeEventListener("online", flushPendingReopens)
    unsubRoute()
    stopReopenListeners = undefined
  }
}
const scheduleReopenDeadline = (mark: string, delay: number) => {
  if (reopenDeadlines.has(mark)) return
  const token = { cancelled: false }
  reopenDeadlines.set(mark, token)
  const signal = AbortSignal.timeout(Math.max(1, delay))
  signal.addEventListener("abort", () => {
    if (reopenDeadlines.get(mark) === token) reopenDeadlines.delete(mark)
    if (token.cancelled) return
    const entry = pendingReopens.get(mark)
    if (entry !== undefined) void reopen(entry.why, entry.reason, entry.mark, entry.within)
  }, { once: true })
}
const clearPendingReopen = (mark: string) => {
  pendingReopens.delete(mark)
  const token = reopenDeadlines.get(mark)
  if (token !== undefined) token.cancelled = true
  reopenDeadlines.delete(mark)
  if (pendingReopens.size === 0) stopReopenListeners?.()
}
const reopen = async (
  why: () => void = () => console.info("auth.device_identity", { outcome: "reopened" }),
  reason: "identity_reopen" | "older_leader" = "identity_reopen",
  mark = REOPENED,
  within = 60_000,
) => {
  if (inFlightReopens.has(mark)) return false
  // Read when used: a browser that blocks storage throws on reaching `sessionStorage`.
  const marks = { getItem: (key: string) => sessionStorage.getItem(key), setItem: (key: string, value: string) => sessionStorage.setItem(key, value) }
  const retain = (delay: number, awaitLock: boolean) => {
    // One pending request retains its deadline and browser lifecycle wakeups, and waits on SIGN_OUT_LOCK when held.
    if (!pendingReopens.has(mark)) {
      pendingReopens.set(mark, { why, reason, mark, within })
      watchReopenSignals()
    }
    if (awaitLock && navigator.locks !== undefined) {
      if (!lockWaiters.has(mark)) {
        lockWaiters.add(mark)
        void navigator.locks.request(SIGN_OUT_LOCK, { mode: "shared" }, () => {
          lockWaiters.delete(mark)
          const entry = pendingReopens.get(mark)
          if (entry !== undefined) void reopen(entry.why, entry.reason, entry.mark, entry.within)
        }).catch(() => {
          // expected: lock wait rejected; lifecycle signals still retry pending reopens
          lockWaiters.delete(mark)
        })
      }
    } else {
      scheduleReopenDeadline(mark, delay)
    }
    return false
  }
  if (!reopenDue(marks, mark, within, Date.now())) {
    let delay = within
    try { delay = Math.max(1, Number(marks.getItem(mark)) + within - Date.now()) } catch { /* expected: blocked storage skips the reopen throttle */ }
    return retain(delay, false)
  }
  inFlightReopens.add(mark)
  try {
    if (!(await wipe.reopen(reason))) return retain(within, true)
    clearPendingReopen(mark)
    try { marks.setItem(mark, String(Date.now())) } catch { /* expected: blocked storage cannot prevent an accepted reopen */ }
    why()
    return true
  } finally {
    inFlightReopens.delete(mark)
  }
}
// Adopting in place (decision 0023, "Adopting in place"): a page that opened the visitor's data asks its leader to
// claim it for the person signed in now, instead of reopening every page, and waits for the receipt.
let adoption: { readonly personId: string | undefined; readonly settle: (outcome: Adoption) => void } | undefined
const adopted = (receipt: Receipt) => {
  // Every page on the visitor's data takes the person who adopted it, whichever page asked.
  if (receipt.outcome === "verified" && receipt.owner !== undefined && receipt.owner !== VISITOR && deviceOwner === VISITOR) {
    deviceOwner = receipt.owner
    // The person came to the visitor's data only now: the outbox's writes stored before writes named who queued them
    // stay sealed, never theirs (`Receipt.continuous`, false for an adoption).
    deviceContinuous = receipt.continuous === true
    console.info("auth.device_identity", { outcome: "adopted" })
    // What this page syncs and sends goes again now, as theirs.
    window.dispatchEvent(new Event(DEVICE_ADOPTED_EVENT))
  }
  if (receipt.owner === deviceOwner) deviceSessionTag = receipt.sessionTag
  if (adoption === undefined || receipt.owner === undefined) return
  adoption.settle(
    receipt.owner === adoption.personId && deviceOwner === receipt.owner
      ? "adopted"
      : receipt.owner === VISITOR
      ? "unavailable"
      : "refused",
  )
}
const adopt = (session: SessionState, signal: AbortSignal) =>
  activation.state() !== "retained" || deviceOwner !== VISITOR
    ? Promise.resolve<Adoption>("refused")
    : new Promise<Adoption>((resolve) => {
      // The request's Effect timeout aborts this wait too: an older leader that never answers reopens the page.
      const aborted = () => adoption?.settle("refused")
      adoption = {
        personId: session.signedIn ? session.personId : undefined,
        settle: (outcome) => {
          signal.removeEventListener("abort", aborted)
          adoption = undefined
          resolve(outcome)
        },
      }
      signal.addEventListener("abort", aborted, { once: true })
      if (signal.aborted) aborted()
      else identity.postMessage({ request: "adopt" })
    })
const accept = (message: unknown) => {
  const receipt = readReceipt(message)
  if (receipt === undefined) return
  if (activation.state() === "retained") return adopted(receipt)
  if (activation.state() !== "pending") return
  if (receipt.owner !== undefined) {
    deviceOwner = receipt.owner
    deviceSessionTag = receipt.sessionTag
    deviceContinuous = receipt.continuous === true
    activation.allow()
    return
  }
  // Reopening or not, this page never opens the data it was told of: it runs on memory until it loads again.
  sealedUntilSignIn = receipt.outcome === "signed_out" || receipt.outcome === "unverified"
  if (receipt.reopen === true) reopen()
  activation.refuse()
}
const identity = new BroadcastChannel(IDENTITY_MESSAGE)
identity.onmessage = (event: MessageEvent) => accept(event.data)
const outboxChanges = new BroadcastChannel("smithers-outbox-changed")
const outboxListeners = new Set<() => void>()
outboxChanges.onmessage = () => { for (const listener of outboxListeners) listener() }
const memoryOutbox = memoryStorage()
let retainedOutbox: IndexedDBAdapter | undefined
const outboxStorage = async () => {
  await activation.ready
  return activation.state() === "retained" ? (retainedOutbox ??= new IndexedDBAdapter(OUTBOX_DATABASE, "transactions")) : memoryOutbox
}

// The device store: the app's shared SQLite database in the engine worker's OPFS pool (@smthrs/platform-browser's
// `SharedSqlite`), one per origin, reached by every tab through the leading tab's worker. The outbox: IndexedDB,
// sending when the browser says it can, led by one tab through @smthrs/platform-browser's Web Lock service.
const host: Omit<Host, "editorTabId" | "editorTabPersistent" | "editorTabRefusal"> = {
  // Read when used: a browser that blocks storage throws on reaching `localStorage`, which the marks answer as none.
  refusalMarks: RefusalMarks.make({
    storage: {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
      removeItem: (key) => localStorage.removeItem(key),
      key: (index) => localStorage.key(index),
      get length() {
        return localStorage.length
      },
    },
    principal: () => (activation.state() === "retained" ? deviceOwner : undefined),
    changes: (listener) => {
      const heard = (event: StorageEvent) => {
        if (event.storageArea === localStorage) listener(event.key)
      }
      window.addEventListener("storage", heard)
      return () => window.removeEventListener("storage", heard)
    },
  }),
  ...(firstPaint?.bindSearch === undefined ? {} : { earlyIssueSearch: {
    show: (owner, name, q, issues) => firstPaint.showSearch?.(owner, name, q, issues),
    bind: (ask, forget) => firstPaint.bindSearch!((owner, name, q) => {
      // Router history owns the URL even before React mounts. The route consumes the same read at hand-over.
      const search = new URLSearchParams(router.history.location.search)
      if (q === "") search.delete("q")
      else search.set("q", q)
      const suffix = search.size === 0 ? "" : `?${search}`
      router.history.replace(`${router.history.location.pathname}${suffix}`)
      // Browser history batches writes. The shell observes DOM changes before that batch may flush.
      router.history.flush()
      ask(owner, name, q)
    }, forget),
  } }),
  persistence: {
    open: async () => {
      try {
        await activation.ready
        if (activation.state() !== "retained") throw sealed()
        return await SharedSqlite.open({ name: ENGINE_NAME })
      } finally {
        // Opened, or on memory from here on.
        markStage(performance, "store")
      }
    },
    make: (database, coordinator) => createBrowserWASQLitePersistence({ database, ...(coordinator ? { coordinator } : {}) }),
    // A tab of an older build leading one of the store's collections refuses this build's migrated rows: every page
    // loads again, that tab's included, and gets the current build (src/device/olderLeader.ts, decision 0021 §2).
    coordinator: () =>
      watchLeader(new BrowserCollectionCoordinator({ dbName: "smithers" }), (error) => {
        if (!olderLeader(deviceRegistry, error)) return
        reopen(() => console.info("device.leader", { outcome: "older_build_reopened" }), "older_leader", OLDER_LEADER_REOPENED, 10 * 60_000)
      }),
  },
  // A tab that stops leading the outbox lets go of the writes another tab then sends or takes back (src/outboxFollower.ts).
  outbox: followingOutbox({
    start: startOfflineExecutor,
    changes: {
      publish: () => outboxChanges.postMessage(null),
      subscribe: (listener) => { outboxListeners.add(listener); return () => { outboxListeners.delete(listener) } },
    },
    // The device's IndexedDB outbox once this page may open the device's data; memory otherwise.
    storage: {
      withLock: async (name, action) => (await outboxStorage()) === memoryOutbox
        ? memoryOutbox.withLock(name, action)
        : navigator.locks.request(`${OUTBOX_DATABASE}:${name}`, action),
      get: async (key) => (await outboxStorage()).get(key),
      set: async (key, value) => (await outboxStorage()).set(key, value),
      setMany: async (entries) => {
        const adapter = await outboxStorage()
        if (adapter === memoryOutbox) {
          await memoryOutbox.setMany(entries)
          return
        }
        // The adapter initializes its schema first. Both admission rows then commit in one native transaction.
        await adapter.get("outbox:admission-counter")
        await new Promise<void>((resolve, reject) => {
          const opening = indexedDB.open(OUTBOX_DATABASE, 1)
          opening.onerror = () => reject(opening.error)
          let refused = false
          opening.onblocked = () => { refused = true; reject(new Error("Outbox admission database blocked")) }
          opening.onsuccess = () => {
            const database = opening.result
            if (refused) { database.close(); return }
            let transaction: IDBTransaction
            try { transaction = database.transaction("transactions", "readwrite") }
            catch (error) { database.close(); reject(error); return }
            transaction.oncomplete = () => { database.close(); resolve() }
            transaction.onabort = () => { database.close(); reject(transaction.error ?? new Error("Outbox admission aborted")) }
            try {
              const store = transaction.objectStore("transactions")
              for (const [key, value] of entries) store.put(value, key)
            } catch (error) { transaction.abort(); reject(error) }
          }
        })
      },
      delete: async (key) => (await outboxStorage()).delete(key),
      keys: async () => (await outboxStorage()).keys(),
      clear: async () => (await outboxStorage()).clear(),
    },
    online: new WebOnlineDetector(),
    // A queued write is sent only as who queued it: the device's owner when this page opened its data. Another
    // owner's writes, such as an earlier owner's left in IndexedDB after the browser evicted the device store, stay
    // sealed in the outbox (`Outbox.Principal`).
    principal: outboxPrincipal(
      () => (activation.state() === "retained" ? deviceOwner : undefined),
      () => deviceContinuous,
    ),
  }),
  lock: WebLock.make(navigator.locks),
  isOnline: () => navigator.onLine,
  storage: StoragePersistence.make(navigator.storage),
  // The theme paints `<html data-theme>`, which @smthrs/ui's palette reads, and mirrors the mode into localStorage,
  // which index.html paints from before the store opens. Without a preference the page follows the system.
  theme: {
    paint: (mode) => {
      if (mode === undefined) document.documentElement.removeAttribute(THEME_ATTRIBUTE)
      else document.documentElement.setAttribute(THEME_ATTRIBUTE, mode)
    },
    mirror: (mode) => {
      try {
        if (mode === undefined) localStorage.removeItem(THEME_MIRROR_KEY)
        else localStorage.setItem(THEME_MIRROR_KEY, mode)
      } catch {
        // expected: blocked storage keeps the mode in the store, which the next load paints once it opens
      }
    },
    systemChanges: matchMedia("(prefers-color-scheme: dark)"),
    system: () => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
    painted: () => {
      const mode = document.documentElement.getAttribute(THEME_ATTRIBUTE)
      return mode === "dark" || mode === "light" ? mode : undefined
    },
  },
  // Copy permalink writes here; the browser refuses without the page's focus or permission.
  clipboard: (text) => navigator.clipboard.writeText(text),
  // Navigation answers only after the router completes.
  navigate: navigateTo(router, window.location.origin),
  reopenRoute: () => void router.invalidate(),
  pathname: () => router.state.location.pathname,
  // A bug report names the page before its form, carries the build and the window (docs/features/bugs.md).
  pages: (listener) => router.subscribe("onResolved", (event) => listener(event.toLocation.pathname)),
  build: BUILD,
  screen: () => ({ browser: navigator.userAgent, viewport: `${window.innerWidth}x${window.innerHeight}` }),
  // `app/web/open` (src/features/web/url.ts): `http:` pages on this machine open in a new tab only under the dev
  // server. A person's own `/web … tab` opens its tab here, inside their keypress, when the browser still allows it:
  // The host obtains a real tab handle before dropping its opener and navigating without a referrer. Activation
  // consumption cannot be the receipt: WebKit leaves it active after opening the tab.
  web: {
    policy: { localHttp: import.meta.env.DEV, appOrigin: window.location.origin },
    openTab: (href) => {
      if (!navigator.userActivation?.isActive) return false
      const tab = window.open("about:blank", "_blank")
      if (tab === null) return false
      // The new document is still ours. Sever its opener before any outside document can run, and let an actual
      // noreferrer link navigate it: location.replace would send the app's referrer.
      tab.opener = null
      const link = tab.document.createElement("a")
      link.href = href
      link.rel = "noreferrer"
      tab.document.body.appendChild(link)
      link.click()
      return true
    },
  },
  // The repository view's language server: TypeScript in a worker of its own, started when a TypeScript or JavaScript
  // file first shows, so its bundle loads only then (docs/features/code-intelligence.md).
  codeIntelWorker: () => new Worker(new URL("./features/code-intel/language.worker.ts", import.meta.url), { type: "module" }),
  // The leading tab's engine runs client flows (decision 0011). Under the dev server a session fault
  // reaches it through its worker name (src/test/authFaults.ts).
  engineName: ENGINE_NAME,
  engineWorker: () => {
    // A page already on memory never starts a worker that could lead over the device's data.
    if (activation.state() === "memory") return failedWorker(sealed)()
    const search = new URLSearchParams(window.location.search)
    const dev = new URLSearchParams([...search].filter(([key]) => key === "faults"))
    // Vite reads the worker's `type` statically, so it comes after the spread.
    const worker = new Worker(new URL("./flows/engine.worker.vibe", import.meta.url), {
      ...(import.meta.env.DEV && dev.toString() !== "" ? { name: `dev:${dev}` } : {}),
      type: "module",
    })
    engineWorker = worker
    markStage(performance, "worker")
    // Its own receipt when it leads; a stopped engine or a failed worker sends none, and this page runs on memory.
    worker.addEventListener("message", (event) => {
      if (event.data?._tag === "@smthrs/platform-browser/EngineStopped") activation.refuse()
      else accept(event.data)
    })
    worker.addEventListener("error", () => activation.refuse())
    // A leader in another tab answers with its receipt, checked against the browser's session now.
    identity.postMessage({ request: true })
    return worker
  },
  // The tab's title, which counts the agent's open questions (decision 0015).
  title: { read: () => document.title, write: (title) => void (document.title = title) },
  // Sign-out's wipe: mark it and tell every page, this one included; each stops and loads again (src/wipe.ts).
  wipe: wipe.wipe,
  finishSignOut: wipe.finishSignOut,
}

const render: BootOptions["render"] = (
  chat,
  auth,
  theme,
  repo,
  commands,
  views,
  web,
  status,
  branch,
  terminal,
  transcript,
  issues,
  runs,
  flows,
  home,
  spend,
  attention,
  todos,
  codeIntel,
  pulls,
  plugins,
  files,
  secrets,
  docs,
  domains,
  personalModel,
  firstRun,
  mcp,
  profile,
  workbench,
  billing,
  fork,
  projects,
) =>
  root.render(
    <StrictMode>
      <SmithersUiStyles withTheme />
      <AppErrorBoundary reload={() => reloadWith("error_retry")}>
        <AppProviders
          views={{
            chat, auth, theme, repo, commands, views, web, status, branch, terminal, transcript, issues, runs, flows, home,
            spend, attention, todos, codeIntel, pulls, plugins, files, secrets, docs, domains, personalModel, firstRun, mcp, profile, workbench, billing, fork,
          }}
        >
          {/* The routes' loaders open what they show through these (src/router.tsx). */}
          <ProjectFormProvider value={projects}>
            <RouterProvider
              router={router}
              context={{ repo, home, docs, views, branch, terminal, issues, pulls, todos, runs, flows, plugins, domains, secrets, mcp, profile, workbench, billing, fork }}
            />
          </ProjectFormProvider>
        </AppProviders>
      </AppErrorBoundary>
    </StrictMode>,
  )

// ChatApi's `401` to a read of a conversation's messages shard is told as it arrives, under the transport that then
// reads the session again: that read may never answer, and what ChatApi refused is hidden without it.
const readDenials = shardReadDenials()

const page = {
  origin: window.location.origin,
  // Every request to ChatApi waits for the activation and carries the device's owner while this page has its data
  // open. Every session answer, Auth's at startup and on reconnect alike, checks the activation again: one naming
  // someone else, or a person signing in while this page is sealed until they do, reopens every page.
  fetch: boundFetch(readDenials.observing(verifyingFetch(prefetchingFetch(window.fetch.bind(window), repoPrefetch), firstPaint)), {
    origin: window.location.origin,
    principal: () => (activation.state() === "retained" && deviceOwner !== undefined ? deviceOwner : NO_DEVICE_DATA),
    sessionTag: () => deviceSessionTag,
    credentialStorage: host.outbox.storage,
    withCredential: (action, signal) => navigator.locks?.request("smithers-credential-state",
      signal === undefined ? {} : { signal }, action) ?? action(),
    ready: activation.ready,
    reauthorize: async () => reopen(),
    signOut: wipe.signOut,
    reopensOnSignIn: () => activation.state() === "memory" && sealedUntilSignIn,
    adopt,
  }),
  readDenials,
  reload: reloadWith,
  host,
  target: window,
  startedAt: performance.timeOrigin,
  timeline: performance,
  // Keys' `mod` is ⌘ on a Mac, Ctrl elsewhere (src/plugins/keymap.ts).
  mac: /Mac|iPhone|iPad/.test(navigator.platform),
  records,
  render,
}

// Under the dev server, `?faults` opens the app on faulty services for the end-to-end tests of unhappy paths
// (src/test/e2e.ts). A production build drops this branch, and the test module with it. Either way, a wipe a sign-out
// marked finishes first, and a page whose wipe couldn't delete starts on stores that aren't the device's
// (src/wipe.ts `unwiped`). Leaving on a wipe drops the view, then stops the program.
void Promise.all([Promise.resolve(firstPaint?.handOver()).then((held) => wipe.open(held)), claimEditorTabId({
  storage: { getItem: (key) => sessionStorage.getItem(key), setItem: (key, value) => sessionStorage.setItem(key, value) },
  locks: navigator.locks, page: window, randomId: () => crypto.randomUUID(),
})]).then(([wiped, editorTab]) => {
  if (wiped === "unsupported") {
    wipe.close()
    // The application never starts here, so its buffered host records cannot report this capability failure.
    console.info("browser.unsupported", { capability: "web_locks" })
    root.render(<StrictMode><SmithersUiStyles withTheme /><main role="alert"><EmptyState title="This browser needs Web Locks" /></main></StrictMode>)
    return
  }
  if (!wiped) activation.refuse()
  const tabHost: Host = {
    ...host,
    editorTabId: editorTab.id,
    ...(editorTab.persistent ? { formSnapshot: PendingSnapshot.make({
      getItem: (key) => sessionStorage.getItem(key),
      setItem: (key, value) => sessionStorage.setItem(key, value),
      removeItem: (key) => sessionStorage.removeItem(key),
    }, `smithers-flow-pending:${editorTab.id}`, () => activation.state() === "retained" ? deviceOwner : undefined) } : {}),
    ...(editorTab.persistent ? { writeSnapshot: PendingSnapshot.make({
      getItem: (key) => sessionStorage.getItem(key),
      setItem: (key, value) => sessionStorage.setItem(key, value),
      removeItem: (key) => sessionStorage.removeItem(key),
    }, `smithers-write-pending:${editorTab.id}`, () => activation.state() === "retained" ? deviceOwner : undefined) } : {}),
    editorTabPersistent: editorTab.persistent,
    ...(editorTab.reason === undefined ? {} : { editorTabRefusal: editorTab.reason }),
  }
  const opened = { ...page, host: wiped ? tabHost : unwiped(tabHost) }
  const leaving = (stop: () => Promise<void>) =>
    wipe.started(() => {
      repoPrefetch?.revoke()
      tabHost.formSnapshot?.clear()
      tabHost.writeSnapshot?.clear()
      root.unmount()
      return stop()
    })
  if (import.meta.env.DEV && "coldReadHolds" in window) {
    void import("./test/e2e")
      .then((e2e) => e2e.startWithColdReads(opened, window))
      .then(({ stop }) => leaving(stop))
  } else if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("admission-faults")) {
    void import("./test/e2e")
      .then(e2e => e2e.startWithAdmissionFaults(opened, window))
      .then(({ stop }) => leaving(stop))
  } else if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("faults")) {
    void import("./test/e2e")
      .then((e2e) => e2e.startWithFaults(opened, window.location.search, window))
      .then(({ stop }) => leaving(stop))
  } else {
    leaving(start(opened, realServices(opened)).stop)
  }
})
