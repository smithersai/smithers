import vibelang from "vibelang-vite"
import { ensureGuiTestInput } from "../mvp/infra/gui-test-input.mjs"
import { defineConfig } from "vitest/config"

if (process.env.SH_WAITLIST_ACCOUNT_TEST === "1") await ensureGuiTestInput()

export default defineConfig({
  plugins: [vibelang()],
  test: {
    environment: "node",
    include: ["test/**/*.test.{ts,mjs}"],
  },
})
