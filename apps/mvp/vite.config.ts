import { join } from "node:path"
import react from "@vitejs/plugin-react"
import { ConfigProvider, Effect } from "effect"
import vibelang from "vibelang-vite"
import { defineConfig } from "vite"
import { VitePWA } from "vite-plugin-pwa"
import { buildOf, smithersBuild } from "./dev/build.ts"
import { devHttps } from "./dev/https.ts"
import { commandMaxSeconds } from "./src/features/sandbox/config.ts"
import { DOCS_SITE, FRAME_POLICY, PAGE_HEADERS, shellCaches } from "./src/pwa.ts"

// The app's offline shell, for the service worker to precache: ONLY the core shell and worker, never hundreds of
// lazy syntax grammars, editors or route screens (which runtimeCaching caches on first use).
const SHELL = [
  "index.html",
  "manifest.webmanifest",
  "icon*.{svg,png}",
  "assets/index-*.{js,css}",
  "assets/engine.worker-*.js",
  "assets/wa-sqlite-*.wasm",
  "assets/rolldown-runtime-*.js",
  "assets/vendor-react-*.js",
  "assets/vendor-effect-*.js",
  "assets/vendor-tanstack-*.js",
  "assets/vendor-radix-*.js",
  "assets/app-shared-*.js",
  "assets/Geist-*.woff2",
  "assets/GeistMono-*.woff2",
]

// Never the service worker's: ChatApi, the Electric shape proxy, the telemetry relay and the model endpoint.
const API = /^\/api\//

// The deployment's longest command, from the environment its Worker deploys from and read as the Worker reads it
// (decision 0088): the browser's run tool states it (src/features/sandbox/flows.ts `COMMAND_MAX_SECONDS`). The app and
// ChatApi deploy together from one environment, and a value the Worker would refuse fails the build here.
const COMMAND_MAX_SECONDS = Effect.runSync(commandMaxSeconds.parse(ConfigProvider.fromEnv()))

// Alchemy injects the Cloudflare plugin, which runs worker/index.ts beside the app in dev and build.
export default defineConfig(({ command }) => ({
  plugins: [
    // A workspace package exports its source, so the app and worker/index.ts can import `.vibe` modules; each compiles
    // with its own package's tsconfig.
    vibelang(),
    // The app's pages refuse to be framed under the dev server too, as public/_headers has Cloudflare serve them
    // (src/pwa.ts PAGE_HEADERS). Cloudflare's Vite plugin skips _headers in dev, so this sets them on every response
    // before any other middleware answers.
    {
      name: "smithers-page-headers",
      enforce: "pre",
      configureServer: (server) => {
        server.middlewares.use((_request, response, next) => {
          for (const [name, value] of Object.entries(PAGE_HEADERS)) response.setHeader(name, value)
          next()
        })
      },
    },
    react(),
    // The build's name, from the deployed revision: in the bundle for bug reports, and in /version.json (dev/build.ts).
    smithersBuild(buildOf(process.env, import.meta.dirname)),
    // The dev server over HTTPS and HTTP/2 at https://localhost:1443, as Cloudflare serves the app (dev/https.ts,
    // docs/infrastructure.md#https-and-http2). Its certificate is this machine's, kept beside the dev service worker.
    devHttps(join(import.meta.dirname, "node_modules", ".dev-https")),
    // The app is a PWA (docs/decisions/0011-the-agent-runs-in-the-browser.md §5): installable, and its service worker
    // serves the shell offline after one online visit (0002 §8). The service worker only serves files; it never runs
    // the flow engine, and never caches or answers /api/*.
    VitePWA({
      registerType: "autoUpdate",
      // main.tsx imports the virtual registration module so an activated update reloads open tabs.
      // Keep auto injection: with autoUpdate this also enables skipWaiting and clientsClaim in the generated worker.
      injectRegister: "auto",
      // The shell's glob already lists the icons.
      includeManifestIcons: false,
      manifest: {
        name: "Smithers",
        short_name: "Smithers",
        start_url: "/app",
        scope: "/",
        display: "standalone",
        background_color: "#f8f9fc",
        theme_color: "#f8f9fc",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      workbox: {
        // Dev caches only its explicit shell plus modules fetched at runtime. Never precache stale generator files.
        globPatterns: command === "serve" ? [] : SHELL,
        // The language server's worker and TypeScript's lib files (src/features/code-intel/language.worker.ts) load
        // only when a TypeScript or JavaScript file first shows; the runtime cache below keeps them once they have.
        globIgnores: ["**/language.worker-*.js", "**/lib.*.d-*.js"],
        // The app's bundle and the engine worker are each over Workbox's 2 MiB default (2.7 and 2.3 MB on
        // 2026-10-20), which fails `vite build`; an offline reload needs both precached.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: "index.html",
        // The docs site answers its own paths on the app's hostname (infra/DocsSite.ts); the shell never stands in.
        navigateFallbackDenylist: [API, DOCS_SITE],
        cleanupOutdatedCaches: true,
        // A module the precache doesn't list (lazy routes, editors, grammars, or dev modules) is kept once fetched so an
        // offline reload still has it. Content-hashed `/assets/*` are immutable and answer cache-first; everything else
        // answers network-first.
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin, request }: { readonly url: URL; readonly sameOrigin: boolean; readonly request: { readonly method: string } }) =>
              sameOrigin && request.method === "GET" && url.pathname.startsWith("/assets/"),
            handler: "CacheFirst",
            options: { cacheName: "smithers-assets" },
          },
          {
            // Never an embedded page: another origin's, which this worker never sees (src/pwa.ts).
            urlPattern: shellCaches,
            handler: "NetworkFirst",
            options: { cacheName: "smithers-shell", networkTimeoutSeconds: 3 },
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: "module",
        navigateFallback: "index.html",
        // Every app route falls back to the shell offline, as in production; /api/* and the docs site's paths never do.
        navigateFallbackAllowlist: [new RegExp(`^(?!${API.source.slice(1)}|${DOCS_SITE.source.slice(1)})`)],
        // The dev service worker is generated here, outside the source tree.
        resolveTempFolder: () => join(import.meta.dirname, "node_modules", ".vite-pwa-dev"),
      },
    }),
    // The first paint's shell (src/firstPaint/shell.ts): src/firstPaint/inline.ts bundled into one inline script at the
    // top of `<body>`, so a cold issue page's or issues list's read starts as the document parses, before the app's
    // bundle loads. Inline, it costs no request of its own.
    {
      name: "smithers-first-paint",
      transformIndexHtml: async () => {
        const { build } = await import("esbuild")
        const built = await build({
          entryPoints: [command === "build"
            ? join(import.meta.dirname, "src", "firstPaint", "inline.ts")
            : join(import.meta.dirname, "src", "test", "coldPaint.ts")],
          bundle: true,
          write: false,
          format: "iife",
          minify: command === "build",
          target: "es2022",
          platform: "browser",
        })
        return [{ tag: "script", children: built.outputFiles[0]!.text, injectTo: "body-prepend" }]
      },
    },
    // What the app frames: only https: pages (src/pwa.ts FRAME_POLICY), in every build.
    {
      name: "smithers-frame-policy",
      transformIndexHtml: () => [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: FRAME_POLICY },
          injectTo: "head-prepend",
        },
      ],
    },
    // Preload the engine worker and wa-sqlite WASM in parallel with the entry bundle so worker activation starts
    // immediately instead of waiting sequentially behind JS download and parse.
    {
      name: "smithers-preload-worker",
      transformIndexHtml: {
        order: "post",
        handler: (_html, ctx) => {
          const bundle = ctx.bundle
          if (bundle === undefined) return []
          const tags: Array<{ tag: string; attrs: Record<string, string | boolean>; injectTo: "head" }> = []
          for (const fileName of Object.keys(bundle)) {
            if (/^assets\/engine\.worker-.*\.js$/.test(fileName)) {
              tags.push({ tag: "link", attrs: { rel: "preload", href: `/${fileName}`, as: "script", crossorigin: true }, injectTo: "head" })
            } else if (/^assets\/wa-sqlite-.*\.wasm$/.test(fileName)) {
              tags.push({ tag: "link", attrs: { rel: "preload", href: `/${fileName}`, as: "fetch", crossorigin: true }, injectTo: "head" })
            }
          }
          return tags
        },
      },
    },
  ],
  define: { "globalThis.__SANDBOX_COMMAND_MAX_SECONDS__": JSON.stringify(COMMAND_MAX_SECONDS) },
  // A build gives web workers only these plugins, not the app's: the engine worker imports `.vibe` modules too.
  worker: { format: "es", plugins: () => [vibelang()] },
  // TypeScript is the language server worker's one CommonJS import: bundled up front, so the first TypeScript file the
  // dev server shows doesn't reload every page to optimize it.
  optimizeDeps: { include: ["typescript"] },
  // The dev server transforms the app's entry and its workers' as it starts, so a dependency a change newly imports, such
  // as a new `effect/*` module, is optimized before the first page loads instead of reloading every open page (Vite's
  // "optimized dependencies changed. reloading", which answers 504 to the modules the pages were still loading).
  server: {
    // The built-PWA offline relay forwards this reserved hostname to the real API.
    allowedHosts: ["smithers.test"],
    port: 5190,
    strictPort: true,
    fs: { strict: true },
    warmup: { clientFiles: ["./src/main.tsx", "./src/flows/engine.worker.vibe", "./src/features/code-intel/language.worker.ts"] },
  },
  build: {
    target: "esnext",
    rolldownOptions: {
      output: {
        // Group stable core vendor libraries and entry-shared modules (`$initial` only) into long-lived immutable
        // chunks so initial load stays at ~6 JS files while every lazy route, editor, diff viewer, terminal and syntax
        // grammar stays strictly on-demand.
        codeSplitting: {
          groups: [
            { name: "vendor-react", test: /node_modules\/(react|react-dom|scheduler)\//, tags: ["$initial"], priority: 40 },
            { name: "vendor-effect", test: /node_modules\/effect\//, tags: ["$initial"], priority: 35 },
            { name: "vendor-tanstack", test: /node_modules\/(@tanstack|@electric-sql)\//, tags: ["$initial"], priority: 30 },
            { name: "vendor-radix", test: /node_modules\/(@radix-ui|@floating-ui)\//, tags: ["$initial"], priority: 25 },
            { name: "app-shared", tags: ["$initial"], minShareCount: 2, priority: 10 },
          ],
        },
      },
    },
  },
}))
