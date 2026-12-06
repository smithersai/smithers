import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const install = {
  name: "install",
  run: "pnpm install --frozen-lockfile --prefer-offline",
  timeoutSeconds: 600
}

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

const mvpDocs = CiJob.make("mvp-docs", {
  steps: [
    install,
    {
      name: "mvp-docs-test",
      run: "node --test packages/repo-targets/contracts/mvp-docs.test.mjs",
      timeoutSeconds: 300
    }
  ]
})

const siteDeployment = CiJob.make("site-deployment", {
  steps: [
    install,
    {
      name: "deployment-test",
      run: "node --import=vibelang/register --test apps/site/scripts/deployment.test.mjs",
      timeoutSeconds: 300
    }
  ]
})

export default Flow.make("docs-freshness", {
  description: "Daily documentation freshness checks: docs sync parity, MVP architecture doc links, and site deployment validation.",
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    docsCheck: CiJob.Result,
    mvpDocs: CiJob.Result,
    siteDeployment: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      docsCheck: docsCheck.call(run),
      mvpDocs: mvpDocs.call(run),
      siteDeployment: siteDeployment.call(run)
    })
})
