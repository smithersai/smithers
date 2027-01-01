/**
 * Targets for the CI product site (`ci.smithers.sh`) and the Worker that watches it.
 *
 * @since 1.0.0
 */
import { Smithers } from "@smthrs/targets"

const suites = [
  "packages/ci/scripts/splash.browser.mjs",
  "packages/ci/scripts/report.browser.mjs",
  "packages/ci/scripts/playground.browser.mjs",
  "packages/ci/scripts/cloud-offer.test.mjs",
  "apps/ci-site/inquiries.test.mjs",
  "apps/ci-site/content.eval.mjs",
  "apps/ci-site/funnel.eval.mjs",
  "apps/ci-site/resend.eval.mjs",
  "apps/ci-site/status.eval.mjs",
  "apps/ci-site/ops/cloud-health.test.mjs",
  "apps/ci-site/ops/cloud-watch.test.mjs",
  "apps/ci-site/ops/cohorts.test.mjs",
  "apps/ci-site/ops/eval.test.mjs",
  "apps/ci-site/ops/monitor.test.mjs",
  "apps/ci-site/ops/outcomes.test.mjs"
]

/**
 * Builds the site, then checks its pages in Chromium and its Workers in workerd. The build writes
 * `dist` and refreshes the checked-in splash page, so the suites run after it in one command.
 *
 * @since 1.0.0
 * @category test
 */
const test = Smithers.Shell.Test({
  summary: "Build the CI product site and check its pages, forms, funnel and health monitor.",
  shell: `node packages/ci/scripts/site/build.mjs && node --test ${suites.join(" ")}`,
  data: [
    ...suites.map((path) => Smithers.file(`//${path}`)),
    Smithers.glob("//apps/ci-site/**/*.{js,mjs,ts}"),
    Smithers.file("//packages/ci/scripts/site/build.mjs"),
    Smithers.file("//packages/ci/docs/splash/index.html")
  ],
  sandbox: "none"
})

export const Package = Smithers.Package({ targets: { test } })
