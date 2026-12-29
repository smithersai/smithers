/**
 * Targets for `smithers-sh` and the Always-On 5-Minute Canary Pipeline.
 *
 * @since 1.0.0
 */
import { Smithers } from "@smthrs/targets"

const cwd = "apps/sh"

const canarySources = [
  Smithers.glob("//apps/sh/src/canary/**/*.ts"),
  Smithers.file("//apps/sh/worker/CanaryCore.ts"),
  Smithers.file("//apps/sh/worker/CanaryWorker.ts"),
  Smithers.file("//apps/sh/alchemy.canary.run.ts"),
  Smithers.file("//apps/sh/tsconfig.json"),
  Smithers.file("//apps/sh/worker/tsconfig.json"),
]

const canaryTests = [
  Smithers.file("//apps/sh/src/canary/previous-run.mjs"),
  Smithers.glob("//apps/sh/test/Canary*.test.ts"),
  Smithers.glob("//apps/sh/test/Canary*.test.mjs"),
  Smithers.file("//apps/sh/vitest.canary.config.ts"),
  Smithers.file("//apps/sh/eslint.config.js"),
]

// The package typecheck script covers the whole app and Worker projects, so a
// change outside the canary directory must also invalidate canaryCheck.
const canaryCheckInputs = [
  Smithers.glob("//apps/sh/src/**/*"),
  Smithers.glob("//apps/sh/test/**/*"),
  Smithers.glob("//apps/sh/e2e/**/*"),
  Smithers.glob("//apps/sh/worker/**/*"),
  Smithers.file("//apps/sh/alchemy.canary.run.ts"),
  Smithers.file("//apps/sh/eslint.config.js"),
  Smithers.file("//apps/sh/package.json"),
  Smithers.file("//apps/sh/PACKAGE.ts"),
  Smithers.file("//apps/sh/tsconfig.json"),
  Smithers.file("//apps/sh/vitest.canary.config.ts"),
]

/**
 * Run the live Always-On Canary suite on demand (`smthrs target //apps/sh:canary`).
 * Declared as `ToolRun` so confined builds without external network never execute it automatically.
 *
 * @since 1.0.0
 * @category test
 */
const canary = Smithers.ToolRun({
  command: "node",
  args: ["src/canary/cli.ts", "--json"],
  inputs: canarySources,
  cwd,
})

/**
 * Unit tests for the canary probes, SLA/timeout/content assertions, anti-flap SQLite state,
 * multi-channel alerts, Cloudflare Worker handlers, and Alchemy cron config.
 *
 * @since 1.0.0
 * @category test
 */
const canaryTest = Smithers.Vitest({
  tests: [Smithers.glob("test/Canary*.test.ts"), Smithers.glob("test/Canary*.test.mjs")],
  sources: [...canarySources, ...canaryTests, Smithers.file("//.github/workflows/canary.yml")],
  config: Smithers.file("vitest.canary.config.ts"),
  environment: "node",
  coverage: false,
  passWithNoTests: false,
  cwd,
})

/**
 * Typecheck and lint the canary runner, worker, Alchemy config, and tests.
 *
 * @since 1.0.0
 * @category build
 */
const canaryCheck = Smithers.Shell.Test({
  summary: "Typecheck and ESLint-check the apps/sh canary pipeline with zero warnings.",
  shell: "cd apps/sh && pnpm run typecheck && pnpm run lint",
  data: canaryCheckInputs,
  timeout: "5m",
})

/**
 * The whole suite: the CLI, the server, the Workers, the pages and the Chromium cases. It also reads
 * the CI viewer, the docs site and the workflows, so its verdict is never reused.
 *
 * @since 1.0.0
 * @category test
 */
const test = Smithers.Vitest({
  tests: [Smithers.glob("test/**/*.test.{ts,mjs}")],
  sources: [
    Smithers.glob("{infra,public,scripts,spec,src,test,worker}/**"),
    Smithers.glob("*.{html,js,ts}"),
    Smithers.file("package.json"),
  ],
  config: Smithers.file("vitest.config.ts"),
  environment: "node",
  passWithNoTests: false,
  cache: false,
  cwd,
})

/**
 * The open-source page's repository list against its generator.
 *
 * @since 1.0.0
 * @category test
 */
const openSourceTest = Smithers.NodeTest({
  runner: Smithers.testRunner([Smithers.file("//apps/sh/scripts/open-source.test.mjs")]),
  srcs: [Smithers.glob("//apps/sh/scripts/*open-source*"), Smithers.file("//apps/sh/open-source.html")],
  cache: false,
})

export const Package = Smithers.Package({
  targets: {
    canary,
    canaryTest,
    canaryCheck,
    openSourceTest,
    test,
  },
})
