// This shared hostname has several independent HTML entry points. Let the
// network handle navigation. The dashboard's SPA fallback previously returned
// its precached index.html (the Factory home page) for every repository.
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()))

self.addEventListener("activate", (event) => {
  event.waitUntil(activate())
})

async function activate() {
  await self.clients.claim()
  const windows = await self.clients.matchAll({ type: "window" })
  // Refresh only read-only Factory pages caught behind the old app shell.
  // Do not navigate dashboard tabs or clear the origin’s storage.
  // Navigation waits for activation, so never await it inside waitUntil.
  for (const client of windows) {
    const url = new URL(client.url)
    if (url.origin !== self.location.origin || url.search || client.frameType !== "top-level") continue
    if (["/", "/tevm", "/tevm/", "/smithers", "/smithers/"].includes(url.pathname)) {
      void client.navigate(client.url).catch(() => {})
    }
  }
}
