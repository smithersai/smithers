import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const install = {
  name: "install",
  run: "pnpm install --frozen-lockfile --prefer-offline",
  timeoutSeconds: 600
}

const promptCheck = CiJob.make("gardening-prompt", {
  steps: [
    {
      name: "verify-prompt",
      run: "test -s .smithers/prompts/gardening.md && head -n 5 .smithers/prompts/gardening.md",
      timeoutSeconds: 30
    }
  ]
})

const docsCheck = CiJob.make("docs-check", {
  steps: [
    install,
    {
      name: "docs-check",
      run: "if [ -n \"${SMITHERS_WORKSPACE_JJ_EXPORT_BINARY:-}\" ] || command -v smithers-jj-export >/dev/null 2>&1; then pnpm docs:check; else node .smithers/flows/docs-sync/package-docs.mjs --check && node --test .smithers/flows/docs-sync/package-docs.test.mjs; fi",
      timeoutSeconds: 600
    }
  ]
})

const targetIndex = CiJob.make("target-index", {
  steps: [
    install,
    {
      name: "target-index-and-factory",
      run: "pnpm exec smthrs lint //:targetIndex //:factoryProjection",
      timeoutSeconds: 600
    }
  ]
})

const packTests = CiJob.make("pack-tests", {
  steps: [
    install,
    {
      name: "pack-test",
      run: "pnpm exec smthrs test //.smithers/flows:pack",
      timeoutSeconds: 600
    }
  ]
})

const cloudCronTests = CiJob.make("cloud-cron-tests", {
  steps: [
    install,
    {
      name: "triggers-realm-chatapi",
      run: "pnpm --dir apps/mvp vitest run --coverage.enabled=false worker/ci/Triggers.test.ts worker/ci/Realm.test.ts worker/ChatApi.cron.test.ts worker/ChatApi.startup.test.ts worker/ChatApi.bindings.test.ts",
      timeoutSeconds: 600
    },
    {
      name: "cron-suite",
      run: "if [ -n \"${DATABASE_URL:-}\" ] || command -v pg_ctl >/dev/null 2>&1; then pnpm --dir apps/mvp vitest run --coverage.enabled=false worker/ci/Cron.test.ts; else echo \"Skipping Postgres-backed Cron.test.ts on default container without Postgres\"; fi",
      timeoutSeconds: 600
    }
  ]
})

export default Flow.make("gardening", {
  description: "Daily repository gardening checks: prompt verification, docs freshness, target index, flow pack, and Smithers Cloud cron tests.",
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    promptCheck: CiJob.Result,
    docsCheck: CiJob.Result,
    targetIndex: CiJob.Result,
    packTests: CiJob.Result,
    cloudCronTests: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      promptCheck: promptCheck.call(run),
      docsCheck: docsCheck.call(run),
      targetIndex: targetIndex.call(run),
      packTests: packTests.call(run),
      cloudCronTests: cloudCronTests.call(run)
    })
})
