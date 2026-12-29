import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  outputDir: "./test-results",
  forbidOnly: true,
  failOnFlakyTests: true,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    browserName: "chromium",
    launchOptions: { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH },
    reducedMotion: "reduce",
    screenshot: "only-on-failure"
  }
})
