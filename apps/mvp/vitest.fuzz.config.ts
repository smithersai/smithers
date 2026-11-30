import { ensureGuiTestInput } from "./infra/gui-test-input.mjs"
import vibelang from "vibelang-vite"
import { defineConfig } from "vitest/config"

await ensureGuiTestInput()

export default defineConfig({
  plugins: [vibelang({ project: "tsconfig.json" })],
  test: {
    include: ["**/*.fuzz.test.{ts,vibe}"],
    environment: "node",
    testTimeout: 30_000
  }
})
