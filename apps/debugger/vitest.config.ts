import vibelang from "vibelang-vite"
import { defineConfig } from "vitest/config"

export default defineConfig({
  // Tests import the core, whose workspace packages include `.vibe` sources.
  plugins: [vibelang({ project: "tsconfig.json" })],
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000
  }
})
