import { defineConfig } from "vite"

export default defineConfig({
  build: { outDir: "dist/ui", emptyOutDir: true, target: "es2022", sourcemap: true }
})
