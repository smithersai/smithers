import vibelang from "vibelang-vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vibelang()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.SMITHERS_SH_API ?? "http://127.0.0.1:8787",
        changeOrigin: true,
        ws: true,
      },
      "/auth": {
        target: process.env.SMITHERS_SH_API ?? "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  build: {
    target: "es2022",
    sourcemap: true,
  },
})
