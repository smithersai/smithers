import { fileURLToPath } from "node:url"
import { preview } from "vite"
import { materialize } from "../../gui-assets/release.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const outDir = await materialize("terminal", root)
const target = process.env.SMITHERS_SH_API ?? "http://127.0.0.1:8787"
const server = await preview({
  root, configFile: false, build: { outDir },
  preview: {
    port: 5173,
    proxy: {
      "/api": { target, changeOrigin: true, ws: true },
      "/auth": { target, changeOrigin: true },
    },
  },
})
server.printUrls()
