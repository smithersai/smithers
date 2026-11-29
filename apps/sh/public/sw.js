// Kill-switch replacing the legacy apps/mvp Workbox PWA service worker.
// Deletes all legacy precache/runtime caches, unregisters itself, and reloads open tabs onto smithers.sh.
self.addEventListener("install", () => {
  self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys()
        await Promise.all(keys.map((key) => caches.delete(key)))
      } catch {
        // Ignore CacheStorage errors
      }
      await self.registration.unregister()
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      for (const client of clients) {
        try {
          await client.navigate(client.url)
        } catch {
          // Ignore clients that cannot be navigated
        }
      }
    })(),
  )
})
