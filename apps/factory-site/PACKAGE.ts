/**
 * Targets for the software factory site and its lab.
 *
 * @since 1.0.0
 */
import { Smithers } from "@smthrs/targets"

/**
 * The pages, the discovery index, the workshop and the lab's models.
 *
 * @since 1.0.0
 * @category test
 */
const test = Smithers.NodeTest({
  runner: Smithers.testRunner([
    Smithers.file("//apps/factory-site/continuation.test.mjs"),
    Smithers.file("//apps/factory-site/discovery.test.mjs"),
    Smithers.file("//apps/factory-site/paper.test.mjs"),
    Smithers.file("//apps/factory-site/refresh.test.mjs"),
    Smithers.file("//apps/factory-site/repository-replay.test.mjs"),
    Smithers.file("//apps/factory-site/site.test.mjs"),
    Smithers.file("//apps/factory-site/workshop.test.mjs"),
    Smithers.file("//apps/factory-site/workspace.test.mjs"),
    Smithers.file("//apps/factory-site/lab/catalog.test.mjs"),
    Smithers.file("//apps/factory-site/lab/costs.test.mjs"),
    Smithers.file("//apps/factory-site/lab/coverage.test.mjs"),
    Smithers.file("//apps/factory-site/lab/dispatch.test.mjs"),
    Smithers.file("//apps/factory-site/lab/environments.test.mjs"),
    Smithers.file("//apps/factory-site/lab/intake.test.mjs"),
    Smithers.file("//apps/factory-site/lab/outputs.test.mjs"),
    Smithers.file("//apps/factory-site/lab/sequences.test.mjs"),
    Smithers.file("//apps/factory-site/lab/steering.test.mjs")
  ]),
  srcs: [Smithers.glob("//apps/factory-site/**/*.{css,js,md,mjs,ts}")],
  cache: false
})

export const Package = Smithers.Package({ targets: { test } })
